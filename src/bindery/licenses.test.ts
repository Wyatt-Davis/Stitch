import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { contrastRatio } from "./format.ts";
import { parseLicenses } from "./licenses-page.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("licenses.html lists every component in licenses.txt", () => {
  const source = fs.readFileSync(path.join(root, "public/licenses.txt"), "utf8");
  const html = fs.readFileSync(path.join(root, "licenses.html"), "utf8");
  const components = parseLicenses(source);
  assert.ok(components.length >= 8);
  for (const component of components) {
    assert.ok(html.includes(component.title), component.title);
    assert.ok(html.includes(component.license), component.license);
  }
  assert.equal(components.length, html.match(/<h2>/g)?.length);
  assert.match(html, /<title>Licenses — Stitch<\/title>/);
  assert.match(html, /<h1>Licenses<\/h1>/);
  assert.equal(html.includes("Open-source licenses"), false);
  const app = fs.readFileSync(path.join(root, "src/bindery/app.tsx"), "utf8");
  assert.match(app, />\s*Licenses\s*<\/button>/);
  assert.match(app, /location\.protocol !== "file:"/);
  assert.match(app, /download="stitch\.html"/);
  assert.equal(app.includes("Open-source licenses"), false);
  assert.match(html, /href="licenses\.txt"/);
  assert.match(html, /Plain text version/);
  assert.match(html, /You can rebuild and replace these files from the source above/);
  assert.match(html, /complete source and build scripts/);
  assert.equal(html.includes("<script"), false);
  assert.ok(contrastRatio("#f3e6cc", "#0b2422") >= 4.5);
  assert.ok(contrastRatio("#1e1408", "#e8a928") >= 4.5);
  assert.ok(contrastRatio("#e8a928", "#0b2422") >= 4.5);
  assert.ok(contrastRatio("#f3e6cc", "#0f2d2a") >= 4.5);
});
