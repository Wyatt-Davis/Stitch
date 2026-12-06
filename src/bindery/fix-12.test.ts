import assert from "node:assert/strict";
import test from "node:test";
import { outputFilename } from "../../packages/engine/src/ingest.ts";

function bytes(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertSafe(name: string) {
  assert.equal(name.includes("\uFFFD"), false, name);
  assert.equal(hasLoneSurrogate(name), false, name);
  assert.ok(bytes(name) <= 180, `${bytes(name)} bytes`);
  assert.equal(name.endsWith(".m4b"), true);
}

test("an emoji is kept whole or dropped, never split into a lone surrogate", () => {
  const headphones = outputFilename(`${"a".repeat(199)}🎧`, "Auth");
  assertSafe(headphones);
  assert.equal(headphones.includes("🎧"), false);
  assert.equal(headphones, `${"a".repeat(169)} - Auth.m4b`);

  const kept = outputFilename("Night 🎧", "Ada");
  assertSafe(kept);
  assert.equal(kept, "Night 🎧 - Ada.m4b");

  const family = "👨‍👩‍👧‍👦";
  const dropped = outputFilename(`${"a".repeat(160)}${family}`, "Auth");
  assertSafe(dropped);
  assert.equal(dropped.includes("\u200d"), false);
  assert.equal(dropped, `${"a".repeat(160)} - Auth.m4b`);

  const acute = outputFilename(`${"a".repeat(168)}e\u0301`, "Auth");
  assertSafe(acute);
  assert.equal(acute.includes("\u0301"), false);
  assert.equal(acute, `${"a".repeat(168)} - Auth.m4b`);
});

test("broken scalars in the title or author never reach the filename", () => {
  const name = outputFilename("Good\uFFFD \uD800Title", "Au\uDFFFth");
  assertSafe(name);
  assert.equal(name, "Good Title - Auth.m4b");
});

test("a 300-character Ä title keeps the author and stays within 180 bytes", () => {
  const name = outputFilename("Ä".repeat(300), "Auth");
  assertSafe(name);
  assert.equal(name.includes(" - Auth"), true);
  assert.equal(name, `${"Ä".repeat(84)} - Auth.m4b`);
  assert.equal(bytes(name), 179);
});

test("the author is kept whole up to 60 bytes while the title shortens first", () => {
  const name = outputFilename("Ä".repeat(300), "Ä".repeat(40));
  assertSafe(name);
  assert.equal(name, `${"Ä".repeat(56)} - ${"Ä".repeat(30)}.m4b`);
  assert.equal(bytes("Ä".repeat(30)), 60);
});

test("leading and trailing dots and spaces are stripped from the title and the author", () => {
  assert.equal(outputFilename(".hidden title.", "Auth"), "hidden title - Auth.m4b");
  assert.equal(outputFilename(" .hidden title. ", " .Auth. "), "hidden title - Auth.m4b");
  assert.equal(outputFilename("Title.", "Author."), "Title - Author.m4b");
  assert.equal(outputFilename("hidden.title", "A.B."), "hidden.title - A.B.m4b");
});

test("reserved filename characters and newlines still become spaces", () => {
  for (const ch of ["/", "\\", ":", "*", "?", '"', "<", ">", "|", "\n", "\r"]) {
    assert.equal(outputFilename(`A${ch}B`, "C"), "A B - C.m4b");
  }
  assert.equal(outputFilename("A\r\nB\tC"), "A B C.m4b");
  assert.equal(outputFilename("A//B\\\\C", "D\nE"), "A B C - D E.m4b");
  assert.equal(outputFilename("The Buried Giant", "Kazuo Ishiguro"), "The Buried Giant - Kazuo Ishiguro.m4b");
});

test("truncation cuts at a word boundary within 20 characters, otherwise on a grapheme", () => {
  assert.equal(outputFilename(`${"a".repeat(160)} ${"b".repeat(40)}`), `${"a".repeat(160)}.m4b`);
  assert.equal(outputFilename(`${"a".repeat(155)} ${"b".repeat(40)}`), `${"a".repeat(155)}.m4b`);
  const hard = outputFilename(`${"a".repeat(154)} ${"b".repeat(40)}`);
  assert.equal(hard, `${"a".repeat(154)} ${"b".repeat(21)}.m4b`);
  assert.equal(bytes(hard), 180);
  const noSpace = outputFilename(`${"a".repeat(30)} ${"b".repeat(200)}`);
  assert.equal(noSpace, `${"a".repeat(30)} ${"b".repeat(145)}.m4b`);
  assert.equal(bytes(noSpace), 180);
  assertSafe(hard);
  assertSafe(noSpace);
});
