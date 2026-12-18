import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

export function run(command, args, { env, signal, cwd, capture = false }) {
  signal?.throwIfAborted();
  const child = spawn(command, args, {
    env, cwd, windowsHide: true, shell: false,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  return new Promise((resolve, reject) => {
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === "win32" && process.env.SystemRoot) {
        const killer = join(process.env.SystemRoot, "System32/taskkill.exe");
        const result = spawnSync(killer, ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore", timeout: 10000 });
        if (result.status === 0) return;
      }
      child.kill(signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM");
    };
    signal?.addEventListener("abort", stop, { once: true });
    let stdout = "", stderr = "", failure;
    child.stdout?.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.once("error", error => { failure = error; });
    child.once("close", (code, reason) => {
      signal?.removeEventListener("abort", stop);
      if (failure) reject(failure);
      else if (signal?.aborted) reject(signal.reason);
      else resolve({ code: code ?? (reason === "SIGINT" ? 130 : 143), stdout, stderr });
    });
  });
}

export function describe(root, components) {
  const { rea, ghidra, jdk, jadx, apktool, adb, wabt } = components;
  const environment = {};
  if (ghidra) environment.GHIDRA_INSTALL_DIR = ghidra.home;
  if (jdk) environment.JAVA_HOME = jdk.home;
  if (jadx) environment.REA_JADX_MCP_JAR = join(jadx.home, "jadx.jar");
  if (apktool) environment.REA_APKTOOL_COMMAND = join(apktool.home, "apktool.cmd");
  if (adb) environment.REA_ADB_PATH = join(adb.home, "adb.exe");
  if (wabt) environment.REA_WABT_BIN_DIRECTORY = join(wabt.home, "bin");
  return { root, components, entry: join(rea.home, "scripts/rea.mjs"), environment };
}

export function childEnvironment({ environment }, source = process.env) {
  const env = {};
  let path;
  for (const [key, value] of Object.entries(source)) {
    if (Object.hasOwn(environment, key.toUpperCase())) continue;
    if (environment.JAVA_HOME) {
      if (/^(JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH)$/i.test(key)) continue;
      if (/^path$/i.test(key)) {
        path = value;
        continue;
      }
    }
    env[key] = value;
  }
  if (environment.JAVA_HOME)
    env.PATH = [join(environment.JAVA_HOME, "bin"), path].filter(Boolean).join(";");
  return { ...env, ...environment };
}

export async function probe(info, cwd, signal) {
  const env = childEnvironment(info, {
    SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    PATH: join(process.env.SystemRoot, "System32"), TEMP: cwd, TMP: cwd,
    HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
  });
  const check = async (command, args, expected) => {
    const timeout = AbortSignal.timeout(90000);
    const result = await run(command, args, {
      env, cwd, capture: true, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (result.code || !expected(result.stdout.trim()))
      throw Error("Startup check failed for " + command + ": " + (result.stderr + result.stdout).slice(-600));
  };
  const { rea, jdk, apktool, wabt, ghidra, jadx } = info.components;
  await check(process.execPath, [info.entry, "--version"], value => value === rea.version);
  if (ghidra || jadx) {
    const providers = [...(ghidra ? ["--provider", "ghidra"] : []), ...(jadx ? ["--provider", "jadx"] : [])];
    await check(process.execPath, [info.entry, "doctor", ...providers, "--format", "json"],
      value => JSON.parse(value).healthy === true);
  }
  if (jdk) {
    const java = join(jdk.home, "bin/java.exe");
    await check(java, ["-XX:-UsePerfData", "--list-modules"], value => /^jdk\.compiler@/m.test(value));
    if (apktool) await check(java, ["-XX:-UsePerfData", "-jar", join(apktool.home, "apktool.jar"), "--version"],
      value => value === apktool.version);
  }
  if (wabt) {
    for (const name of ["wasm-validate", "wasm-objdump", "wasm2wat"])
      await check(join(wabt.home, "bin", name + ".exe"), ["--version"], value => value === wabt.version);
  }
}
