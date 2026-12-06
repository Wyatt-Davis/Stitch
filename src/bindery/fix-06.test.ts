import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

async function menu(page: Page) {
  await page.getByRole("button", { name: "Menu" }).click();
}

test("the single-file build opened from file:// shows licenses and hides Download HTML", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const context = await browser.newContext();
  const blocked: string[] = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("file:") || url.startsWith("blob:") || url.startsWith("data:")) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(pathToFileURL(path.join(root, "public/stitch.html")).href, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await menu(page);
  assert.equal(await page.getByRole("link", { name: "Download HTML" }).count(), 0);
  await page.getByRole("button", { name: "Licenses" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const text = (await dialog.evaluate((el) => el.textContent)) ?? "";
  assert.match(text, /FFmpeg WebAssembly core/);
  assert.match(text, /GPL-2\.0-or-later/);
  assert.match(text, /GNU GENERAL PUBLIC LICENSE/);
  assert.match(text, /mpg123 MP3 decoder/);
  assert.match(text, /LGPL-2\.1/);
  assert.match(text, /GNU LESSER GENERAL PUBLIC LICENSE/);
  assert.deepEqual(blocked, []);
  assert.deepEqual(errors, []);
  await browser.close();
});

test("the hosted build still offers Download HTML", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await menu(page);
  await page.getByRole("link", { name: "Download HTML" }).waitFor();
  await page.getByRole("button", { name: "Licenses" }).click();
  const text = (await page.getByRole("dialog").evaluate((el) => el.textContent)) ?? "";
  assert.match(text, /GNU GENERAL PUBLIC LICENSE/);
  assert.match(text, /GNU LESSER GENERAL PUBLIC LICENSE/);
  await browser.close();
});
