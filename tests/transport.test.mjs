import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { session } from "../scripts/session.mjs";
import { remove } from "../modules/install.js";

test("empty stdio session passes initialization, catalog pages, ping and EOF through the child process", async t => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(resolve(".tmp/stdio-"));
  t.after(() => remove(dir));
  const child = join(dir, "server.mjs");
  const runner = join(dir, "runner.mjs");
  const transport = pathToFileURL(resolve("modules/process.js")).href;
  await writeFile(runner, [
    'import { run } from "' + transport + '";',
    'process.exitCode = (await run(process.execPath, process.argv.slice(2), {})).code;',
  ].join("\n"));
  await writeFile(child, [
    'import { createInterface } from "node:readline";',
    'const lines = createInterface({input:process.stdin});',
    'let ready = false;',
    'for await (const line of lines) {',
    '  const { id, method, params } = JSON.parse(line);',
    '  if (method === "notifications/initialized") { ready = true; continue; }',
    '  const tools = [{name: params.cursor || "first", description: "Łódź 世界", inputSchema:{type:"object"}}];',
    '  const result = method === "initialize" ? {protocolVersion:params.protocolVersion} :',
    '    method === "tools/list" && ready ? {tools,nextCursor:params.cursor ? undefined : "second"} : {};',
    '  console.log(JSON.stringify({jsonrpc:"2.0", id, result}));',
    '}',
  ].join("\n"));
  const direct = await session([child], dir, process.env);
  assert.deepEqual(direct.tools.map(tool => tool.name), ["first", "second"]);
  assert.deepEqual(await session([runner, child], dir, process.env), direct);
});
