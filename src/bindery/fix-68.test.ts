import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import type { RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function chapter(title: string, startSeconds: number, lengthSeconds: number) {
  return { title, startOffsetMs: Math.round(startSeconds * 1000), lengthMs: Math.round(lengthSeconds * 1000) };
}

function synthetic(runtimeSeconds: number, starts = [0]): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSeconds * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: starts.map((start, index) => chapter(`Part ${index + 1}`, start, 30)),
  };
}

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-b:a", "16k", file,
  ], { stdio: "ignore" });
  return file;
}

async function openReady(page: Page, title = "Sample Book") {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix68-"));
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "Interview.mp3", 8)]);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill(title);
  await page.locator("#book-author").fill("Ada Author");
  await page.getByRole("button", { name: "Add a link" }).click();
  await page.locator(".lookup-form input").waitFor();
}

test("Enter submits the paste field once, and the other Enter cases do not", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let chaptersHits = 0;
  let gate: Promise<void> | null = null;
  const remote = synthetic(8, [0, 3]);
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/chapters")) {
        chaptersHits += 1;
        if (gate) await gate;
        await route.fulfill({ json: remote });
        return;
      }
      await route.fulfill({ json: { title: "Sample Book" } });
    });
    await openReady(page);
    const input = page.locator(".lookup-form input");
    await input.press("Enter");
    await page.getByText("Invalid link").waitFor();
    assert.equal(chaptersHits, 0);

    await input.fill("https://www.audible.com/pd/listed-title/B0TEST0068");
    await input.press("Shift+Enter");
    await input.evaluate((node) => {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }));
    });
    await page.waitForTimeout(200);
    assert.equal(chaptersHits, 0);

    await input.press("Enter");
    await page.getByText("Chapter names found on Audible").waitFor({ timeout: 20_000 });
    assert.equal(chaptersHits, 1);

    await page.getByRole("button", { name: "(wrong chapter names?)" }).click();
    await page.locator(".lookup-form input").waitFor();
    chaptersHits = 0;
    let openGate: () => void = () => {};
    gate = new Promise<void>((resolve) => { openGate = resolve; });
    await input.fill("https://www.audible.com/pd/listed-title/B0TEST0068");
    await input.evaluate((node) => {
      const fire = () => node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      fire();
      fire();
    });
    for (let attempt = 0; attempt < 20 && chaptersHits < 1; attempt += 1) await page.waitForTimeout(50);
    assert.equal(chaptersHits, 1);
    await input.press("Enter");
    await page.waitForTimeout(100);
    assert.equal(chaptersHits, 1);
    openGate();
    gate = null;
    await page.getByText("Chapter names found on Audible").waitFor({ timeout: 20_000 });
  } finally {
    await browser.close();
  }
});

test("a wrong-book error clears the field, and a later Enter still checks the new link", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let mode: "wrong" | "right" = "wrong";
  let chaptersHits = 0;
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/chapters")) {
        chaptersHits += 1;
        await route.fulfill({ json: mode === "right" ? synthetic(8) : synthetic(5 * 3600) });
        return;
      }
      await route.fulfill({ json: { title: mode === "right" ? "Sample Book" : "Other Recording", subtitle: "" } });
    });
    await openReady(page, "Sample Book");
    const input = page.locator(".lookup-form input");
    await input.fill("https://www.audible.com/pd/listed-title/B0TEST0068");
    await page.getByRole("button", { name: "Use this link" }).click();
    const error = page.locator(".lookup-reject");
    await error.waitFor();
    assert.match(await error.innerText(), /That link is a different book \(\d+h \d+m at that link; your files are /);
    assert.equal(await input.inputValue(), "");
    await page.waitForFunction(() => {
      const field = document.querySelector(".lookup-form input");
      return field !== null && document.activeElement === field;
    });
    assert.equal(await page.locator(".lookup-form").count(), 1);
    await error.getByRole("button", { name: "Add a link" }).click();
    assert.equal(await input.inputValue(), "");
    await page.waitForFunction(() => {
      const field = document.querySelector(".lookup-form input");
      return field !== null && document.activeElement === field && (field as HTMLInputElement).value === "";
    });

    mode = "right";
    const before = chaptersHits;
    await input.fill("https://www.audible.com/pd/other-title/B0TEST0069");
    await page.getByText("That link is a different book").waitFor({ state: "hidden" });
    await input.press("Enter");
    await page.locator(".lookup-line").getByText("Chapter names found on Audible").waitFor({ timeout: 20_000 });
    assert.equal(chaptersHits, before + 1);

    await page.getByRole("button", { name: "(wrong chapter names?)" }).click();
    await page.locator(".lookup-form input").waitFor();
    await input.fill("not a link");
    await page.getByRole("button", { name: "Use this link" }).click();
    await page.getByText("Invalid link").waitFor();
    const selected = await input.evaluate((node) => {
      const field = node as HTMLInputElement;
      return field.value === "not a link" && field.selectionStart === 0 && field.selectionEnd === field.value.length;
    });
    assert.equal(selected, true);
    assert.equal(chaptersHits, before + 1);
  } finally {
    await browser.close();
  }
});

test("the paste field keeps Enter and the wrong-book clear, without the wider duration match", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const lookup = readFileSync(new URL("./lookup.ts", import.meta.url), "utf8");
  assert.match(app, /linkSubmitGuard/);
  assert.match(app, /result\.failure === "edition" \|\| result\.failure === "different-book"/);
  const submit = app.slice(app.indexOf("async function submitDifferentLink"), app.indexOf("function openPicker"));
  const reject = submit.slice(submit.indexOf('result.failure === "edition"'), submit.indexOf("const before"));
  assert.match(reject, /setLinkError\(result\.error\)/);
  assert.match(reject, /setLinkDraft\(""\)/);
  assert.equal(reject.includes("applyManual"), false);
  assert.equal(reject.includes("setLinkOpen(false)"), false);
  assert.match(app, /input\.select\(\)/);
  assert.match(lookup, /function sameBookTitle/);
  assert.match(lookup, /function lengthsMatch/);
});
