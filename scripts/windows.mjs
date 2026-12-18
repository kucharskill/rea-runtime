import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { archive, cwd, env, npxArgs, npxRun } from "./consumer.mjs";
import { checkArchive } from "./package-files.mjs";
import { session } from "./session.mjs";
import { childEnvironment } from "../modules/process.js";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
console.log(checkArchive(process.cwd(), archive));
const foreign = join(cwd, "foreign JDK");
mkdirSync(join(foreign, "bin"), { recursive: true });
writeFileSync(join(foreign, "bin/java.exe"), "invalid");
const local = join(cwd, "node_modules/rea-agents");
mkdirSync(join(local, "scripts"), { recursive: true });
writeFileSync(join(local, "package.json"), JSON.stringify({
  name: "rea-agents", version: "999.0.0", bin: { rea: "scripts/rea.mjs" },
}));
writeFileSync(join(local, "scripts/rea.mjs"), "process.exit(77)");
const path = Object.keys(env).find(key => /^path$/i.test(key));
env[path] = join(foreign, "bin") + ";" + env[path];
Object.assign(env, {
  JAVA_HOME: foreign, JDK_JAVA_OPTIONS: "-XX:InvalidOptionForTheTest",
  REA_RUNTIME_CACHE: join(cwd, "private cache"), REA_RUNTIME_OFFLINE: "false",
});
function packed(...args) {
  const result = npxRun(...args);
  assert.equal(result.status, 0, result.stderr.toString() + result.stdout.toString().slice(-500));
  return result.stdout.toString();
}
const version = packed("--version").trim();
const info = () => JSON.parse(packed("runtime", "info", "--json"));
const basic = info();
assert.equal(basic.components.rea.version, version);
assert.deepEqual(Object.keys(basic.components), ["rea"]);
const state = join(basic.root, "runtime.json");
const initial = readFileSync(state);
assert.equal(packed("--version").trim(), version);
assert.deepEqual(readFileSync(state), initial);
const direct = spawnSync(process.execPath, [basic.entry, "--help"], { cwd, env, windowsHide: true });
assert.equal(direct.status, 0);
assert.equal(packed("--help"), direct.stdout.toString());
console.log("REA", version, "CLI, cwd isolation and warm start verified.");
const upstream = await session([basic.entry, "mcp"], cwd, env);
const wrapped = await session(npxArgs("mcp"), cwd, env);
assert.deepEqual(wrapped, upstream);
assert.deepEqual(readFileSync(state), initial);
console.log("Native MCP session, ping, EOF and", wrapped.tools.length, "tool definitions verified.");
const selected = ["ghidra", "jadx", "apktool", "wabt"];
const full = JSON.parse(packed("runtime", "prepare", ...selected));
env.REA_RUNTIME_MODULES = selected.join(",");
env.REA_RUNTIME_OFFLINE = "true";
const current = readFileSync(state);
assert.deepEqual(info(), full);
assert.deepEqual(readFileSync(state), current);
for (const name of ["rea", ...selected, "jdk"]) {
  const item = full.components[name];
  assert.ok(item.home.startsWith(full.root));
  console.log(name, item.version);
}
assert.equal(full.environment.JAVA_HOME, full.components.jdk.home);
const report = JSON.parse(packed("doctor", "--provider", "ghidra", "--provider", "jadx", "--format", "json"));
assert.equal(report.healthy, true);
const selectedEnv = childEnvironment(full, env);
const launch = spawnSync(join(env.SystemRoot, "System32/cmd.exe"),
  ["/d", "/v:off", "/s", "/c", '""%REA_APKTOOL_COMMAND%" --version"'],
  { cwd, env: selectedEnv, windowsHide: true, windowsVerbatimArguments: true });
assert.equal(launch.status, 0, launch.stderr.toString());
assert.equal(launch.stdout.toString().trim(), full.components.apktool.version);
assert.equal(env.JAVA_HOME, foreign);
console.log("Private JDK, offline start, Apktool launcher and", report.scope_checks.length, "doctor checks verified.");
