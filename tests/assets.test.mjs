import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { zipSync, strToU8 } from "fflate";
import { discover, githubAsset, jadxAsset, reaAsset, temurin } from "../modules/provider.js";
import { home, inspect, install, remove } from "../modules/install.js";
import { safePath, untar } from "../modules/archive.js";
import { settings } from "../modules/runtime.js";

const sha256 = "a".repeat(64);
const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
const mock = data => async () => Response.json(data);
const release = (tag_name, name, digest = "sha256:" + sha256) =>
  ({ tag_name, assets: [{ name, digest }], draft: false, prerelease: false });

test("tar extraction accepts nested files and refuses links and traversal", async t => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(resolve(".tmp/tar-"));
  t.after(() => remove(dir));
  const source = join(dir, "test.tgz");
  async function unpack(header) {
    const pack = tar.pack();
    pack.entry(header, header.type ? "" : "sample");
    pack.finalize();
    const parts = [];
    for await (const chunk of pack) parts.push(chunk);
    await writeFile(source, gzipSync(Buffer.concat(parts)));
    return untar(source, dir, "package");
  }
  assert.deepEqual(await unpack({ name: "package/a/b" }), [["a/b", 6]]);
  await assert.rejects(unpack({ name: "package/../bad" }), /Unsafe/);
  await assert.rejects(unpack({ name: "package/link", type: "symlink", linkname: "a" }), /Unexpected/);
});

test("only trusted compatible versions with checksums", async () => {
  const zip = release("Ghidra_12.2_build", "ghidra_12.2_PUBLIC_20261016.zip");
  assert.equal(githubAsset("ghidra", [zip]).version, "12.2");
  assert.throws(() => githubAsset("ghidra", [{ ...zip, body: "SHA-256: " + "b".repeat(64) }]));
  const wabt = v => release(v, "wabt-" + v + "-windows-x64.tar.gz");
  assert.equal(githubAsset("wabt", [wabt("1.1.0"), wabt("1.0.42"), wabt("1.0.41")]).version, "1.0.42");
  assert.throws(() => githubAsset("wabt", [wabt("1.0.41")]));
  assert.throws(() => githubAsset("apktool", [release("v3.0.3", "apktool_3.0.3.jar", null)]));
  const pkg = { name: "rea-agents", version: "7.2.0", engines: { node: ">=22" }, dist: {
    tarball: "https://registry.npmjs.org/rea-agents/-/rea-agents-7.2.0.tgz",
    integrity: "sha512-" + Buffer.alloc(64).toString("base64"),
  } };
  assert.equal(reaAsset(pkg).sha512.length, 128);
  assert.throws(() => reaAsset(pkg, "7.1.0"));
  pkg.dist.tarball = "https://example.org/rea.tgz";
  assert.throws(() => reaAsset(pkg));
  const spec = 'version: "0.8.0", sha256: "' + sha256 +
    '", url: "https://github.com/1013503897/jadx-headless-mcp/releases/download/v0.8.0/jadx-headless-mcp-0.8.0-all.jar"';
  assert.equal(jadxAsset(spec).version, "0.8.0");
  assert.throws(() => jadxAsset(spec, "0.9.0"));
  assert.throws(() => jadxAsset(spec.replace("github.com", "example.org")));
  await assert.rejects(temurin({ min: 25 }, "21+2", {}), /No compatible/);
  const name = "OpenJDK27U-jdk_x64_windows_hotspot_27_1.zip";
  const link = "https://github.com/adoptium/temurin27-binaries/releases/download/jdk-27%2B1/" + name;
  const jdk = { image_type: "jdk", os: "windows", architecture: "x64", jvm_impl: "hotspot", heap_size: "normal",
    package: { checksum: sha256, link, name } };
  const fetcher = mock([{ vendor: "eclipse", release_type: "ga", version_data: { openjdk_version: "27+1" },
    binaries: [jdk] }]);
  assert.equal((await temurin({ min: 25 }, "27+1", { fetcher })).url, link);
  jdk.image_type = "jre";
  await assert.rejects(temurin({ min: 25 }, "27+1", { fetcher }));
});

test("Google download requires choice, license confirmation, stable channel and a user SHA-256", async () => {
  const args = ["runtime", "prepare", "adb"];
  const env = { REA_RUNTIME_CACHE: resolve(".tmp"), REA_RUNTIME_ADB: "37.0.3", REA_RUNTIME_ADB_DOWNLOAD: "true" };
  const parse = () => settings(args, env, "win32", "x64").adb;
  assert.throws(parse, /SHA256/);
  env.REA_RUNTIME_ADB_SHA256 = sha256;
  assert.throws(parse, /license/);
  env.REA_RUNTIME_SDK_LICENSE_ACCEPTED = "true";
  const descriptor = parse();
  const part = (v, channel, license) => '<remotePackage path="platform-tools"><uses-license ref="' + license +
    '"/><channelRef ref="channel-' + channel + '"/><url>platform-tools_r' + v + '-win.zip</url></remotePackage>';
  const preview = part("37.0.4", 2, "android-sdk-preview-license");
  const stable = part("37.0.3", 0, "android-sdk-license");
  const query = xml => discover("adb", descriptor.version, { descriptor, fetcher: async url => {
    assert.equal(url, "https://dl.google.com/android/repository/repository2-3.xml");
    return new Response(xml);
  } });
  assert.deepEqual(await query(preview + stable), {
    url: "https://dl.google.com/android/repository/platform-tools_r37.0.3-win.zip", version: "37.0.3", sha256,
  });
  await assert.rejects(query(preview), /stable/);
  await assert.rejects(query(stable.replace("channel-0", "channel-2")), /stable/);
  await assert.rejects(query(stable.replace("android-sdk-license", "android-sdk-preview-license")), /stable/);
});

test("ZIP verifies before extraction, retains siblings, detects tampering and rejects unsafe paths", async t => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(resolve(".tmp/zip-"));
  t.after(() => remove(dir));
  const local = join(dir, "fixture.zip");
  const root = join(dir, "root");
  await mkdir(root);
  const files = Object.fromEntries(["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt",
    "extra.dll", "source.properties"].map(name => ["platform-tools/" + name, strToU8("Pkg.Revision=37.0.3")]));
  const data = zipSync(files);
  await writeFile(local, data);
  const input = { local, version: "37.0.3", sha256 };
  await assert.rejects(install("adb", input, { root }), /sha256 mismatch/);
  assert.deepEqual(await readdir(root), []);
  for (const path of ["../out", "a\\b", "AUX.txt", "a/../b", "/abs", "C:/bad", "file:stream", "a."])
    assert.equal(safePath(path), false);
  for (const path of ["../out", "NUL.txt", "ADB.exe"]) {
    const bad = zipSync({ ...files, ["platform-tools/" + path]: strToU8("bad") });
    await writeFile(local, bad);
    await assert.rejects(install("adb", { ...input, sha256: checksum(bad) }, { root }));
    assert.deepEqual(await readdir(root), []);
  }
  await writeFile(local, data);
  const item = await install("adb", { ...input, sha256: checksum(data) }, { root });
  const folder = home(root, item);
  assert.ok((await readdir(folder)).includes("extra.dll"));
  await writeFile(join(folder, "adb.exe"), "Pkg.Revision=37.0.4");
  assert.equal(await inspect(root, item), false);
});
