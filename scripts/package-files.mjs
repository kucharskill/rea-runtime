import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function packageFiles() {
  return [
    "LICENSE",
    "package.json",
    "README.md",
    "cli.js",
    "modules/archive.js",
    "modules/cache-lock.js",
    "modules/install.js",
    "modules/provider.js",
    "modules/process.js",
    "modules/runtime.js",
  ].sort();
}

export function checkArchive(cwd, archive) {
  const expected = packageFiles();
  const actual = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split(/\r?\n/);
  assert.deepEqual(
    actual.sort(),
    expected.map((file) => "package/" + file),
  );
  for (const file of expected) {
    const content = execFileSync("tar", ["-xOzf", archive, "package/" + file]);
    assert.deepEqual(content, readFileSync(join(cwd, file)), "Unexpected contents of " + file);
  }
  return "sha512-" + createHash("sha512").update(readFileSync(archive)).digest("base64");
}
