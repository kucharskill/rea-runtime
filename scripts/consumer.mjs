import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import pkg from "../package.json" with { type: "json" };

export const tmp = resolve(".tmp");
mkdirSync(tmp, { recursive: true });
export const archive = join(tmp, pkg.name + "-" + pkg.version + ".tgz");
export const cwd = mkdtempSync(join(tmp, "REA test "));
writeFileSync(join(cwd, "package.json"), '{"name":"consumer","private":true}');
const npx = join(dirname(process.env.npm_execpath), "npx-cli.js");
export const env = { ...process.env };
for (const key of Object.keys(env))
  if (/^(npm_|rea_|ghidra_|java_|javacmd|bundled_jvm|_java_|jdk_java_)/i.test(key)) delete env[key];
Object.assign(env, {
  TMP: tmp, TEMP: tmp, TMPDIR: tmp, npm_config_cache: join(cwd, "npm-cache"),
  npm_config_userconfig: join(cwd, "emptyrc"), npm_config_globalconfig: join(cwd, "globalrc"),
  npm_config_registry: "https://registry.npmjs.org/",
  USERPROFILE: cwd, HOME: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
  npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
  REA_RUNTIME_CACHE: join(cwd, "empty"), REA_RUNTIME_OFFLINE: "true",
});

export function npxArgs(...args) {
  return [
    npx, "-y", "--prefer-online", "--silent", "--ignore-scripts",
    "--package=file:" + relative(cwd, archive).replaceAll("\\", "/"), "--", pkg.name, ...args,
  ];
}

export function npxRun(...args) {
  const result = spawnSync(process.execPath, npxArgs(...args),
    { cwd, env, windowsHide: true, timeout: 900000, maxBuffer: 8 * 1024 ** 2 });
  if (result.error) throw result.error;
  return result;
}
