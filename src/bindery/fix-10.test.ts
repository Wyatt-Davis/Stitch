import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const axe = path.join(root, "node_modules/axe-core/axe.min.js");
const dialogs = ["How it works", "Privacy", "Recent books", "Licenses"];

async function openApp() {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  return { browser, page, errors };
}

async function openDialog(page: Page, name: string) {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Close");
  return dialog;
}

test("each dialog traps Tab and the drop zone cannot be used while it is open", { timeout: 60_000 }, async () => {
  const { browser, page, errors } = await openApp();
  assert.equal(await page.locator("h1.wordmark").innerText(), "Stitch");
  assert.equal(
    await page.locator(".zone").getAttribute("aria-label"),
    "Drop MP3s, cover art, or folders, or press Enter to choose files",
  );
  assert.equal(await page.locator(".zone .lead").innerText(), "Drop MP3s, cover art, or folders");
  await page.evaluate(`(() => {
    window.__fileClicks = 0;
    const orig = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      window.__fileClicks += 1;
      return orig.apply(this, arguments);
    };
  })()`);
  try {
    for (const name of dialogs) {
      await openDialog(page, name);
      const locked = await page.evaluate(() => {
        const root = document.querySelector(".bindery");
        if (!root) return null;
        return {
          inert: root.hasAttribute("inert"),
          overflow: getComputedStyle(root).overflow,
          html: document.documentElement.style.overflow,
          body: document.body.style.overflow,
        };
      });
      assert.deepEqual(locked, { inert: true, overflow: "hidden", html: "hidden", body: "hidden" });
      await page.keyboard.press("Shift+Tab");
      for (let i = 0; i < 10; i += 1) {
        await page.keyboard.press("Tab");
        const inside = await page.evaluate(() => {
          const active = document.activeElement;
          const dialog = document.querySelector("[role=dialog]");
          return !!active && !!dialog && dialog.contains(active);
        });
        assert.equal(inside, true, `${name} lost focus on Tab ${i + 1}`);
      }
      const zone = await page.evaluate(() => {
        const el = document.querySelector(".zone");
        if (!(el instanceof HTMLElement)) return { focused: false };
        const before = document.activeElement;
        el.focus();
        const rect = el.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { focused: document.activeElement === el, left: document.activeElement === before, covered: !el.contains(hit) };
      });
      assert.equal(zone.focused, false, name);
      assert.equal(zone.covered, true, name);
      let actionable = true;
      try {
        await page.locator(".zone").click({ trial: true, timeout: 1000 });
      } catch {
        actionable = false;
      }
      assert.equal(actionable, false, name);
      assert.equal(await page.evaluate("window.__fileClicks"), 0, name);
      assert.equal(await page.getByRole("dialog").count(), 1, name);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
    const restored = await page.evaluate(() => {
      const root = document.querySelector(".bindery");
      if (!root) return null;
      return {
        inert: root.hasAttribute("inert"),
        overflow: getComputedStyle(root).overflow,
        html: document.documentElement.style.overflow,
        body: document.body.style.overflow,
      };
    });
    assert.deepEqual(restored, { inert: false, overflow: "auto", html: "", body: "" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("tabbing out of the menu closes it", { timeout: 60_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    await page.getByRole("button", { name: "Menu" }).click();
    const menu = page.locator("#app-menu");
    await menu.waitFor();
    await menu.locator("button, a").first().focus();
    await page.keyboard.press("Tab");
    assert.equal(await menu.count(), 1);
    await menu.locator("button, a").last().focus();
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => !document.querySelector("#app-menu"));
    assert.equal(await page.locator("#app-menu").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("axe-core reports no violations on the empty, ready, done, and dialog states", { timeout: 240_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix10-"));
  const mp3 = path.join(dir, "Chapter 1.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "0.25", "-c:a", "libmp3lame", "-q:a", "9", mp3,
  ], { stdio: "ignore" });
  const { browser, page, errors } = await openApp();
  const logs: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") logs.push(msg.text());
  });
  try {
    await page.addScriptTag({ path: axe });
    const runAxe = async (state: string) => {
      const found = await page.evaluate<string[]>(`(async () => {
        const result = await window.axe.run();
        return result.violations.map((item) => {
          const targets = item.nodes.map((node) => node.target.join(" ")).join(" | ");
          return item.id + " (" + item.impact + "): " + targets;
        });
      })()`);
      assert.deepEqual(found, [], state);
    };
    await runAxe("empty");
    for (const name of dialogs) {
      await openDialog(page, name);
      await runAxe(name);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(mp3);
    const stitch = page.getByRole("button", { name: "Stitch It" });
    try {
      await stitch.waitFor({ timeout: 60_000 });
    } catch (err) {
      throw new Error(`${(await page.locator("body").innerText()).slice(0, 1200)}\n${logs.join("\n")}\n${String(err)}`);
    }
    const title = page.locator("#book-title");
    if (!(await title.inputValue()).trim()) await title.fill("Sample");
    await runAxe("ready");
    await stitch.click();
    try {
      await page.getByRole("heading", { name: "Ready" }).waitFor({ timeout: 180_000 });
    } catch (err) {
      throw new Error(`${(await page.locator("body").innerText()).slice(0, 1500)}\n${logs.join("\n")}\n${errors.join("\n")}\n${String(err)}`);
    }
    await runAxe("done");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("batch is a How it works step, not a menu item", { timeout: 60_000 }, async () => {
  const { browser, page } = await openApp();
  try {
    await page.getByRole("button", { name: "Menu" }).click();
    assert.doesNotMatch(await page.locator("#app-menu").innerText(), /batch|choose a folder/i);
    await page.getByRole("button", { name: "How it works", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.locator("h3").count(), 0);
    assert.equal(await dialog.locator("button", { hasText: /choose a folder/i }).count(), 0);
    const steps = await dialog.locator("li").allInnerTexts();
    assert.equal(steps.filter((step) => /batch/i.test(step)).length, 1);
  } finally {
    await browser.close();
  }
});
