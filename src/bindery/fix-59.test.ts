import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { PAUSE_BREAKS_LINE } from "./lookup.ts";

const OLD_LINE = "Chapter breaks matched to pauses";

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (/\.(tsx|ts|css|html)$/.test(name) && !name.endsWith(".test.ts")) found.push(full);
  }
  return found;
}

test("the no-names line is the short sentence", () => {
  assert.equal(PAUSE_BREAKS_LINE, "No chapter names found online.");
  assert.equal(PAUSE_BREAKS_LINE.endsWith("."), true);
  assert.equal(PAUSE_BREAKS_LINE.includes("Chapter names found on"), false);
});

test("the old pause-breaks sentence is not in the UI", () => {
  const root = path.resolve(new URL("../../src", import.meta.url).pathname);
  const hits = sourceFiles(root).filter((file) => readFileSync(file, "utf8").includes(OLD_LINE));
  assert.deepEqual(hits, []);
});
