import assert from "node:assert/strict";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { slowNote } from "./copy.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("the slow note waits until the book is longer than 30 minutes", () => {
  assert.equal(slowNote(false, "chrome", 2 * 60), undefined);
  assert.equal(slowNote(false, "other", 30 * 60), undefined);
  assert.equal(slowNote(false, "chrome", 60 * 60), "This may take a while on this computer.");
  assert.equal(slowNote(false, "other", 60 * 60), "This may take a while in this browser. Chrome or Safari is faster.");
  assert.equal(slowNote(true, "chrome", 60 * 60), undefined);
});

async function openApp() {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  return { browser, page, errors };
}

async function seedBooks(page: Page, titles: string[]) {
  await page.evaluate(`(async () => {
    const titles = ${JSON.stringify(titles)};
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("stitch-recent", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("books")) req.result.createObjectStore("books", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("books", "readwrite");
      const store = tx.objectStore("books");
      store.clear();
      const bytes = new Uint8Array([1, 2, 3, 4]);
      for (const title of titles) {
        const blob = new Blob([bytes], { type: "audio/mp4" });
        store.put({ id: title, title, name: title + ".m4b", size: blob.size, savedAt: Date.now(), blob, thumb: null });
      }
      tx.oncomplete = () => resolve(null);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  })()`);
}

async function storedIds(page: Page): Promise<string[]> {
  return page.evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("stitch-recent", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const ids = await new Promise((resolve, reject) => {
      const tx = db.transaction("books", "readonly");
      const req = tx.objectStore("books").getAll();
      req.onsuccess = () => resolve(req.result.map((row) => row.id));
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return ids;
  })()`);
}

async function waitForIds(page: Page, match: (ids: string[]) => boolean, timeout = 8_000) {
  const start = Date.now();
  let last: string[] = [];
  while (Date.now() - start < timeout) {
    last = await storedIds(page);
    if (match(last)) return last;
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for recent books, last saw ${JSON.stringify(last)}`);
}

async function openRecent(page: Page) {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Recent books" }).click();
  await page.getByRole("heading", { name: "Recent books" }).waitFor();
}

test("undo keeps a recent book and closing the dialog deletes one", { timeout: 30_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    await seedBooks(page, ["Keep Me", "Close Me"]);
    await openRecent(page);
    await page.locator(".recent-row", { hasText: "Keep Me" }).getByRole("button", { name: "Delete" }).click();
    const pending = page.locator(".recent-row", { hasText: "Deleted." });
    assert.equal(await pending.count(), 1);
    await pending.getByRole("button", { name: "Undo" }).click();
    assert.equal(await page.locator(".recent-row", { hasText: "Keep Me" }).getByRole("button", { name: "Delete" }).count(), 1);

    await page.locator(".recent-row", { hasText: "Close Me" }).getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Close" }).click();
    await waitForIds(page, (ids) => ids.length === 1 && ids[0] === "Keep Me");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await openRecent(page);
    await page.locator(".recent-title", { hasText: "Keep Me" }).waitFor();
    assert.equal(await page.getByText("Close Me").count(), 0);
    assert.deepEqual(await storedIds(page), ["Keep Me"]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("a recent book is removed after 5 seconds without undo", { timeout: 30_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    await seedBooks(page, ["Drop Me"]);
    await openRecent(page);
    await page.locator(".recent-row", { hasText: "Drop Me" }).getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Undo" }).waitFor();
    await waitForIds(page, (ids) => ids.length === 0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    assert.deepEqual(await storedIds(page), []);
    await openRecent(page);
    assert.equal(await page.getByText("Drop Me").count(), 0);
    assert.equal(await page.getByText("No finished books yet.").count(), 1);
    assert.equal(await page.locator(".recent-total").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("an empty recent list shows no size line", async () => {
  const { browser, page, errors } = await openApp();
  try {
    await seedBooks(page, []);
    await openRecent(page);
    assert.equal(await page.getByText("No finished books yet.").count(), 1);
    assert.equal(await page.locator(".recent-total").count(), 0);
    assert.equal(await page.getByText("0 B on this device").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
