import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export async function session(args, cwd, env) {
  const child = spawn(process.execPath, args, { cwd, env, windowsHide: true });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  const timeout = setTimeout(() => child.kill(), 90000);
  const send = request => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
  let id = 0;
  async function call(method, params = {}) {
    send({ id: ++id, method, params });
    for (;;) {
      const row = await lines.next();
      assert.ok(!row.done, "Unexpected EOF: " + errors);
      const message = JSON.parse(row.value);
      assert.equal(message.jsonrpc, "2.0");
      if (message.id === undefined && message.method) continue;
      assert.equal(message.id, id);
      assert.equal(message.error, undefined, JSON.stringify(message.error));
      return message.result;
    }
  }
  try {
    const init = await call("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" },
    });
    send({ method: "notifications/initialized" });
    const pages = [];
    let cursor;
    do {
      const page = await call("tools/list", cursor ? { cursor } : {});
      pages.push(page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    assert.ok(pages.flat().length);
    assert.deepEqual(await call("ping"), {});
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, errors);
    return { init, tools: pages.flat() };
  } finally {
    child.stdin.end();
    if (child.exitCode === null) await closed;
    clearTimeout(timeout);
  }
}
