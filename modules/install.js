import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import semver from "semver";
import { download, extract, safePath, untar } from "./archive.js";

const native = "native/windows/build/";
const required = {
  rea: ["package.json", "scripts/rea.mjs", "dist/mcp/main.js", "dist/cli-runtime/cliOneShot.js",
    native + "manifest.json", native + "rea-windows-x64.node"],
  jdk: ["release", "bin/java.exe", "bin/javac.exe", "bin/server/jvm.dll", "lib/modules"],
  ghidra: ["Ghidra/application.properties", "support/analyzeHeadless.bat", "support/launch.properties",
    "support/LaunchSupport.jar", "Ghidra/Framework/Utility/lib/Utility.jar", "Ghidra/Features/Base/lib/Base.jar",
    "Ghidra/Features/Decompiler/os/win_x86_64/decompile.exe"],
  jadx: ["jadx.jar"],
  apktool: ["apktool.jar", "apktool.cmd"],
  adb: ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "source.properties", "NOTICE.txt"],
  wabt: ["bin/wasm-validate.exe", "bin/wasm-objdump.exe", "bin/wasm2wat.exe"],
};

const folder = (kind, v) => ({
  rea: "package", ghidra: "ghidra_" + v + "_PUBLIC", jdk: "jdk-" + v, adb: "platform-tools",
  wabt: "wabt-" + v, jadx: "jadx", apktool: "apktool",
})[kind];

export const remove = path => rm(path, { force: true, recursive: true, maxRetries: 5 });
export const id = () => randomBytes(8).toString("hex");
export const read = async file => JSON.parse(await readFile(file, "utf8"));

export async function scratch(operation) {
  const dir = await mkdtemp(join(tmpdir(), "rea-runtime-"));
  try {
    return await operation(dir);
  } finally {
    await remove(dir);
  }
}

async function digest(file, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

export function home(root, { kind, id, version }) {
  if (!Object.hasOwn(required, kind) || !/^[a-f0-9]{16}$/.test(id) || !/^[\d.+]+$/.test(version))
    throw Error("Invalid installation record");
  return join(root, id, folder(kind, version));
}

async function checkMetadata(kind, dir, version, hashes) {
  if (kind === "rea") {
    const pkg = await read(join(dir, "package.json"));
    const win = await read(join(dir, native + "manifest.json"));
    if (pkg.name !== "rea-agents" || pkg.version !== version || pkg.bin?.rea !== "scripts/rea.mjs" ||
        !semver.satisfies(process.versions.node, pkg.engines.node) ||
        win.platform !== "win32" || win.architecture !== "x64" || win.packageVersion !== version ||
        win.artifactSha256 !== hashes[native + "rea-windows-x64.node"])
      throw Error("Incompatible REA package or native module");
    for (const dep of Object.keys(pkg.dependencies)) {
      if (!safePath(dep) || !pkg.bundleDependencies?.includes(dep) ||
          !(await lstat(join(dir, "node_modules", dep, "package.json"))).isFile())
        throw Error("Unbundled REA dependency: " + dep);
    }
  }
  if (kind === "adb") {
    const props = await readFile(join(dir, "source.properties"), "utf8");
    if (/^Pkg\.Revision\s*=\s*([\d.]+)\s*$/m.exec(props)?.[1] !== version)
      throw Error("Unexpected Android Platform-Tools version");
  }
}

export async function inspect(root, item, signal) {
  const { kind, version } = item;
  const dir = home(root, item);
  try {
    if (!(await lstat(join(root, item.id))).isDirectory() || !(await lstat(dir)).isDirectory()) return false;
    const manifest = join(root, item.id, "manifest.json");
    if (await digest(manifest, signal) !== item.manifest) return false;
    const { files, hashes } = await read(manifest);
    const entries = new Map(files);
    for (const [file] of files) {
      if (!safePath(file)) return false;
      for (let i = file.indexOf("/"); i >= 0; i = file.indexOf("/", i + 1))
        entries.set(file.slice(0, i), null);
    }
    const checks = [...entries];
    for (let i = 0; i < checks.length; i += 64) {
      signal?.throwIfAborted();
      const results = await Promise.all(checks.slice(i, i + 64).map(async ([name, size]) => {
        const stat = await lstat(join(dir, name));
        return size === null ? stat.isDirectory() : stat.isFile() && stat.size === size;
      }));
      if (results.includes(false)) return false;
    }
    for (const path of required[kind])
      if (!entries.get(path) || await digest(join(dir, path), signal) !== hashes[path]) return false;
    await checkMetadata(kind, dir, version, hashes);
    return true;
  } catch (error) {
    signal?.throwIfAborted();
    if (["ENOENT", "ENOTDIR"].includes(error.code) || error instanceof SyntaxError) return false;
    throw error;
  }
}

export async function install(kind, descriptor, options) {
  const { root, signal } = options;
  const { version, sha256, sha512 } = descriptor;
  const item = { kind, version, id: id(), checksum: sha512 || sha256 };
  const dir = home(root, item);
  const parent = join(root, item.id);
  await mkdir(parent);
  try {
    await scratch(async tmp => {
      const file = join(tmp, "download");
      await download(file, descriptor, options);
      await mkdir(dir);
      let files;
      if (kind === "rea" || kind === "wabt") files = await untar(file, dir, folder(kind, version), signal);
      else if (kind === "apktool" || kind === "jadx") {
        await copyFile(file, join(dir, kind + ".jar"));
        if (kind === "apktool") {
          const cmd = '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%JAVA_HOME%\\bin\\java.exe" -jar "%~dp0apktool.jar" %*\r\n';
          await writeFile(join(dir, "apktool.cmd"), cmd);
        }
        files = await Promise.all(required[kind].map(async name => [name, (await lstat(join(dir, name))).size]));
      } else files = await extract(file, dir, folder(kind, version), signal);
      const hashes = {};
      for (const name of required[kind]) hashes[name] = await digest(join(dir, name), signal);
      const manifest = join(parent, "manifest.json");
      await writeFile(manifest, JSON.stringify({ files, hashes }), { flag: "wx" });
      item.manifest = await digest(manifest, signal);
    });
    if (!await inspect(root, item, signal)) throw Error("Incomplete " + kind + " installation");
    return item;
  } catch (error) {
    await remove(parent);
    throw error;
  }
}
