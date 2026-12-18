import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { lock } from "./cache-lock.js";
import { compatible, discover, jadxAsset, javaVersion } from "./provider.js";
import { home, id, inspect, install, read, remove, scratch } from "./install.js";
import { describe, probe } from "./process.js";

const modules = ["ghidra", "jadx", "apktool", "wabt", "adb"];
const day = 86400000;

export function select(args, configured = "") {
  if (args[0] !== "runtime" && args.some(arg => ["-h", "--help", "--version"].includes(arg))) return [];
  const selected = configured ? configured.split(",").map(s => s.trim()) : [];
  if (args[0] === "runtime") {
    if (args[1] === "prepare") selected.push(...args.slice(2));
    else if (args[1] !== "info" || args.length !== 3 || args[2] !== "--json")
      throw Error("Use runtime info --json or runtime prepare [ghidra jadx apktool wabt adb]");
  } else {
    if (args[0] === "doctor") {
      for (let i = 1; i < args.length; i++) {
        const name = args[i] === "--provider" ? args[++i] : /^--provider=(.*)$/.exec(args[i])?.[1];
        if (["ghidra", "jadx"].includes(name)) selected.push(name);
      }
    }
    if (args[0] === "inspect-wasm-artifact") selected.push("wabt");
    if (["decode-android-resources", "inspect-apktool-client"].includes(args[0])) selected.push("apktool");
    if (["inspect-android-class", "inspect-android-method", "inspect-android-package",
      "search-android-classes", "trace-android-references", "inspect-android-jni-bindings"].includes(args[0]))
      selected.push("jadx");
  }
  for (const name of selected) if (!modules.includes(name)) throw Error("Unknown runtime module: " + name);
  return modules.filter(name => selected.includes(name));
}

export function settings(args, env = process.env, platform = process.platform, arch = process.arch) {
  if (platform !== "win32" || arch !== "x64") throw Error("Requires Windows x64 and x64 Node.js");
  const cache = env.REA_RUNTIME_CACHE || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, "rea-runtime"));
  if (!cache || !isAbsolute(cache) || /[;"\r\n]/.test(cache) ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(cache)))
    throw Error("Set REA_RUNTIME_CACHE to an absolute local path without semicolons");
  const root = resolve(cache, "win32-x64");
  const selected = select(args, env.REA_RUNTIME_MODULES);
  const offline = env.REA_RUNTIME_OFFLINE || "false";
  if (!["true", "false"].includes(offline)) throw Error("Invalid REA_RUNTIME_OFFLINE");
  const pins = { rea: env.REA_RUNTIME_VERSION || "" };
  if (selected.some(k => ["ghidra", "jadx", "apktool"].includes(k))) selected.push("jdk");
  for (const kind of selected) pins[kind] = env["REA_RUNTIME_" + kind.toUpperCase()] || "";
  for (const [kind, pin] of Object.entries(pins)) {
    if (!pin) continue;
    const valid = kind === "jdk" ? javaVersion.test(pin) :
      ["ghidra", "apktool", "wabt"].includes(kind) ? compatible(kind, pin) : /^\d+\.\d+\.\d+$/.test(pin);
    if (!valid) throw Error("Unsupported version for " + kind + ": " + pin);
  }
  let adb;
  if (selected.includes("adb")) {
    const local = env.REA_RUNTIME_ADB_ZIP;
    const sha256 = env.REA_RUNTIME_ADB_SHA256?.toLowerCase();
    if (!pins.adb || !/^[a-f0-9]{64}$/.test(sha256) || (local && !isAbsolute(local)))
      throw Error("Set REA_RUNTIME_ADB, REA_RUNTIME_ADB_SHA256 and an absolute REA_RUNTIME_ADB_ZIP for first use");
    const download = env.REA_RUNTIME_ADB_DOWNLOAD === "true";
    if (download && (local || env.REA_RUNTIME_SDK_LICENSE_ACCEPTED !== "true"))
      throw Error("Google download requires prior Android SDK license acceptance and no local ZIP");
    adb = { version: pins.adb, local, sha256, download };
  }
  return { root, pins, offline: offline === "true", adb };
}

async function save(file, state) {
  const temp = file + "." + id();
  try {
    const data = JSON.stringify(state);
    await writeFile(temp, data, { flag: "wx" });
    if (await readFile(temp, "utf8") !== data) throw Error("Incomplete runtime record");
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export function requirements(text, version) {
  const props = Object.fromEntries(text.split(/\r?\n/).map(line => line.split("=")));
  const min = Number(props["application.java.min"]);
  const max = Number(props["application.java.max"]) || null;
  if (props["application.version"] !== version || props["application.release.name"] !== "PUBLIC" ||
      !Number.isInteger(min) || min < 1 || !/^\d*$/.test(props["application.java.max"]) ||
      (max && max < min)) throw Error("Invalid Ghidra release or Java requirements");
  return { min, max };
}

export async function ensureRuntime(options) {
  const { root, signal } = options;
  await mkdir(root, { recursive: true });
  const unlock = await lock(root, signal);
  try {
    const checked = new Map();
    // Keep independently verified components usable when a later download fails.
    const pins = { rea: options.pins.rea };
    for (const kind of Object.keys(options.pins)) {
      if (kind === "rea" || kind === "jdk") continue;
      await resolveLocked({ ...options, pins: { ...pins } }, checked);
      pins[kind] = options.pins[kind];
      if (["ghidra", "jadx", "apktool"].includes(kind)) pins.jdk = options.pins.jdk;
    }
    return await resolveLocked(options, checked);
  } finally {
    await unlock();
  }
}

async function resolveLocked(options, checked) {
  const { root, pins, signal, offline, now = Date.now, lookup = discover, verify = probe,
    validate = inspect, create = install, warn = console.error } = options;
  const file = join(root, "runtime.json");
  const state = await read(file).catch(error => {
    if (error.code === "ENOENT") return { attempts: {}, items: [], profiles: [] };
    throw error;
  });
  const valid = item => {
    if (!checked.has(item.id)) checked.set(item.id, validate(root, item, signal));
    return checked.get(item.id);
  };
  const created = [];
  const selected = {};
  const info = set => describe(root, Object.fromEntries(Object.entries(set).map(([kind, item]) =>
    [kind, { version: item.version, home: home(root, item), checksum: item.checksum }])));
  let range = { min: 21, max: null };

  async function choose(kind, pin, descriptor) {
    signal?.throwIfAborted();
    const key = [kind, pin || "latest", descriptor?.sha256].join(":");
    const last = state.attempts[key];
    const accepts = item => item.kind === kind && (!pin || item.version === pin) &&
      (!descriptor || item.checksum === descriptor.sha256) &&
      (kind !== "jdk" || (parseInt(item.version) >= range.min && (!range.max || parseInt(item.version) <= range.max)));
    const candidates = state.items.filter(accepts).sort((a, b) =>
      Number(b.id === last?.active) - Number(a.id === last?.active));
    let cached;
    for (const item of candidates) if (await valid(item)) { cached = item; break; }
    if (offline || (pin && cached) || (last && now() - last.time < day)) {
      if (cached) return cached;
      throw Error(offline ? "No valid offline installation of " + kind :
        "No valid " + kind + " installation. Retry after the 24-hour check interval.");
    }
    if (kind === "adb" && !descriptor.local && !descriptor.download)
      throw Error("Supply your licensed ZIP in REA_RUNTIME_ADB_ZIP");
    // Persist the attempt before network I/O, even if the process is interrupted.
    const attempt = { time: now(), active: cached?.id };
    state.attempts[key] = attempt;
    await save(file, state);
    try {
      const asset = await lookup(kind, pin, { ...options, descriptor, range });
      const checksum = asset.sha512 || asset.sha256;
      let item;
      for (const previous of candidates) {
        if (previous.version === asset.version && previous.checksum === checksum && await valid(previous)) {
          item = previous;
          break;
        }
      }
      if (!item) {
        item = await create(kind, asset, options);
        created.push(item);
        checked.set(item.id, true);
      }
      if (!accepts(item)) throw Error("Incompatible " + kind + " installation");
      return item;
    } catch (error) {
      signal?.throwIfAborted();
      if (!cached) throw error;
      warn("Update failed. Using cached " + kind + ". " + error.message);
      return cached;
    }
  }

  const keys = {};
  try {
    for (const [kind, pin] of Object.entries(pins)) {
      let descriptor;
      if (kind === "adb") descriptor = options.adb;
      if (kind === "jadx") {
        const release = join(home(root, selected.rea), "dist/android/JadxRelease.js");
        descriptor = jadxAsset(await readFile(release, "utf8"), pin);
      }
      const version = descriptor?.version || pin;
      keys[kind] = [kind, version || "latest", descriptor?.sha256].join(":");
      selected[kind] = await choose(kind, version, descriptor);
      if (kind === "ghidra") {
        const props = join(home(root, selected.ghidra), "Ghidra/application.properties");
        range = requirements(await readFile(props, "utf8"), selected.ghidra.version);
      }
    }
    const result = info(selected);
    const profile = Object.fromEntries(Object.entries(selected).map(([kind, item]) => [kind, item.id]));
    if (!state.profiles.some(p => Object.keys(profile).every(k => p[k] === profile[k]))) {
      await scratch(dir => verify(result, dir, signal));
      state.profiles.unshift(profile);
    }
    signal?.throwIfAborted();
    for (const [kind, item] of Object.entries(selected)) {
      const attempt = state.attempts[keys[kind]];
      if (attempt) attempt.active = item.id;
    }
    state.items.unshift(...created);
    if (JSON.stringify(state) !== await readFile(file, "utf8")) await save(file, state);
    return result;
  } catch (error) {
    for (const item of created) await remove(join(root, item.id));
    signal?.throwIfAborted();
    for (const profile of state.profiles) {
      const previous = {};
      for (const [kind, pin] of Object.entries(pins)) {
        const item = state.items.find(i => i.id === profile[kind]);
        if (!item || (pin && item.version !== pin) || (kind === "adb" && item.checksum !== options.adb.sha256) ||
            !await valid(item)) break;
        previous[kind] = item;
      }
      if (Object.keys(previous).length === Object.keys(pins).length) {
        warn("Using previous verified installation. " + error.message);
        return info(previous);
      }
    }
    throw error;
  }
}
