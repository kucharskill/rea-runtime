#!/usr/bin/env node
import { ensureRuntime, settings } from "./modules/runtime.js";
import { childEnvironment, run } from "./modules/process.js";

const args = process.argv.slice(2);
const controller = new AbortController();
const { signal } = controller;
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGBREAK: 131 };
for (const name of Object.keys(signals)) process.on(name, () => controller.abort(name));
try {
  const info = await ensureRuntime({ ...settings(args), signal });
  if (args[0] === "runtime") console.log(JSON.stringify(info, null, 2));
  else process.exitCode = (await run(process.execPath, [info.entry, ...args],
    { env: childEnvironment(info), signal })).code;
} catch (error) {
  if (signal.aborted) process.exitCode = signals[signal.reason];
  else {
    console.error("rea-runtime: " + error.message);
    process.exitCode = 1;
  }
}
