import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { ensureRuntime, requirements, select, settings } from "../modules/runtime.js";
import { childEnvironment, run } from "../modules/process.js";
import { id, remove } from "../modules/install.js";

async function fixture(t) {
  const temp = resolve(".tmp");
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "runtime-"));
  t.after(() => remove(root));
  let time = 0;
  const calls = [];
  const options = {
    root, pins: { rea: "" }, now: () => time, warn: () => {},
    lookup: async (kind, pin) => {
      calls.push(kind);
      return { version: pin || (kind === "jdk" ? "27+1" : "7.2.0"), sha256: "a".repeat(64) };
    },
    create: async (kind, asset) => ({ kind, version: asset.version, id: id(), checksum: asset.sha256 }),
    validate: async () => true,
    verify: async () => {},
  };
  return { calls, options, advance: ms => { time += ms; } };
}

test("single activation, exact expiry, offline reuse and failure backoff", async t => {
  const { calls, options, advance } = await fixture(t);
  const a = await Promise.all([ensureRuntime(options), ensureRuntime(options)]);
  assert.deepEqual(a[0], a[1]);
  const file = join(options.root, "runtime.json");
  const state = await readFile(file, "utf8");
  advance(86399999);
  assert.deepEqual(await ensureRuntime(options), a[0]);
  assert.equal(await readFile(file, "utf8"), state);
  advance(1);
  assert.deepEqual(await ensureRuntime({ ...options, offline: true }), a[0]);
  assert.deepEqual(calls, ["rea"]);
  const fail = async () => { calls.push("failed"); throw Error("offline"); };
  assert.deepEqual(await ensureRuntime({ ...options, lookup: fail }), a[0]);
  advance(86399999);
  await ensureRuntime(options);
  assert.deepEqual(calls, ["rea", "failed"]);
  advance(1);
  await ensureRuntime(options);
  assert.deepEqual(calls, ["rea", "failed", "rea"]);
});

test("cold failure is remembered and a pin cannot replace the floating selection", async t => {
  const { calls, options, advance } = await fixture(t);
  await assert.rejects(ensureRuntime({ ...options, lookup: async () => { throw Error("bad digest"); } }), /bad digest/);
  await assert.rejects(ensureRuntime(options), /24-hour/);
  advance(86400000);
  const current = await ensureRuntime(options);
  const pin = { ...options, pins: { rea: "7.1.0" } };
  const old = await ensureRuntime(pin);
  assert.notEqual(current.entry, old.entry);
  assert.deepEqual(await ensureRuntime(options), current);
  await assert.rejects(ensureRuntime({ ...options, offline: true, pins: { rea: "7.0.0" } }), /offline/);
  assert.deepEqual(calls, ["rea", "rea"]);
});

test("probe failure preserves the active installation and cleans the candidate", async t => {
  const { options, advance } = await fixture(t);
  const active = await ensureRuntime(options);
  advance(86400000);
  const result = await ensureRuntime({
    ...options, lookup: async () => ({ version: "7.3.0", sha256: "b".repeat(64) }),
    verify: async info => {
      await mkdir(join(info.components.rea.home, ".."), { recursive: true });
      throw Error("probe");
    },
  });
  assert.deepEqual(result, active);
  assert.deepEqual(await readdir(options.root), ["runtime.json"]);
  assert.deepEqual(await ensureRuntime(options), active);
});

test("separate attempts for optional tools and JDK, no downloads on discovery", async t => {
  const { options, calls, advance } = await fixture(t);
  const extended = { ...options, pins: { rea: "", apktool: "3.0.3", jdk: "" } };
  await ensureRuntime(options);
  await ensureRuntime(extended);
  assert.deepEqual(calls, ["rea", "apktool", "jdk"]);
  advance(86400000);
  await ensureRuntime(extended);
  assert.deepEqual(calls, ["rea", "apktool", "jdk", "rea", "jdk"]);
});

test("two processes share one lookup through the cache lock", async t => {
  const { options } = await fixture(t);
  const code = [
    'import { ensureRuntime } from "./modules/runtime.js";',
    'import { appendFile } from "node:fs/promises";',
    'const root = process.argv[1];',
    'await ensureRuntime({root, pins:{rea:""}, validate:async()=>true,verify:async()=>{},',
    'lookup:async()=>{await appendFile(root+"/count","1");return {version:"7.2.0"}},',
    'create:async()=>({kind:"rea",version:"7.2.0",id:"0123456789abcdef"})});',
  ].join("\n");
  const start = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, options.root],
      { windowsHide: true, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", status => status ? reject(Error("Exit " + status)) : resolve());
  });
  await Promise.all([start(), start()]);
  assert.equal(await readFile(join(options.root, "count"), "utf8"), "1");
});

test("explicit selection, unambiguous routing and Ghidra compatibility", () => {
  for (const command of [["mcp"], ["--version"], ["inspect-android-method", "--help"], ["inspect-adb-client"]])
    assert.deepEqual(select(command), []);
  assert.deepEqual(select(["doctor", "--provider", "ghidra", "--provider=jadx"]), ["ghidra", "jadx"]);
  assert.deepEqual(select(["inspect-wasm-artifact"]), ["wabt"]);
  for (const command of ["inspect-android-class", "inspect-android-method", "inspect-android-package",
    "search-android-classes", "trace-android-references", "inspect-android-jni-bindings"]) {
    assert.deepEqual(select([command]), ["jadx"]);
    for (const flag of ["-h", "--help", "--version"]) assert.deepEqual(select([command, flag]), []);
  }
  assert.deepEqual(select(["inspect-apktool-client"]), ["apktool"]);
  assert.deepEqual(select(["decode-android-resources"]), ["apktool"]);
  assert.deepEqual(select(["mcp"], "apktool,wabt"), ["apktool", "wabt"]);
  for (const flag of ["--help", "--version"]) assert.deepEqual(select([flag], "ghidra,adb"), []);
  assert.deepEqual(select(["runtime", "prepare", "adb"]), ["adb"]);
  assert.throws(() => select(["runtime", "prepare", "other"]));
  assert.throws(() => settings([], {}, "linux", "x64"));
  const env = { REA_RUNTIME_CACHE: resolve(".tmp"), REA_RUNTIME_MODULES: "ghidra" };
  assert.throws(() => settings([], { ...env, REA_RUNTIME_GHIDRA: "12.1" }, "win32", "x64"));
  const text = "application.version=12.2\napplication.release.name=PUBLIC\napplication.java.min=25\napplication.java.max=";
  assert.deepEqual(requirements(text, "12.2"), { min: 25, max: null });
  assert.throws(() => requirements(text + "24", "12.2"));
});

test("arguments, cwd, exit status, isolated Java and cancellation", async t => {
  const { options: { root } } = await fixture(t);
  const source = { Path: "foreign", JaVa_Home: "foreign", JDK_JAVA_OPTIONS: "bad", OTHER: "preserved" };
  const env = childEnvironment({ environment: { JAVA_HOME: root } }, source);
  assert.equal(env.JAVA_HOME, root);
  assert.equal(env.PATH, join(root, "bin") + ";foreign");
  assert.equal(env.OTHER, source.OTHER);
  assert.equal(env.JDK_JAVA_OPTIONS, undefined);
  assert.equal(source.JaVa_Home, "foreign");
  const script = join(root, "echo.mjs");
  await writeFile(script, "console.log(JSON.stringify([process.cwd(),...process.argv.slice(2)]));process.exitCode=37;");
  const args = ["", "Łódź 世界 😄", "a & b", "%PATH%!", 'a "quote"', "a b\\", "@file", "--help"];
  const opts = { cwd: root, capture: true };
  const result = await run(process.execPath, [script, ...args], opts);
  assert.equal(result.code, 37);
  assert.deepEqual(JSON.parse(result.stdout), [root, ...args]);
  const controller = new AbortController();
  const child = run(process.execPath, ["-e", "setInterval(()=>{},1000)"], { ...opts, signal: controller.signal });
  controller.abort(Error("cancelled"));
  await assert.rejects(child, /cancelled/);
});
