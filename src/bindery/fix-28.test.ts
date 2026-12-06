import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("chapter source is one line: found, missed, or looking", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.equal(app.includes("Convert to Numbered Chapters"), false);
  assert.equal(app.includes("Use Different Link"), false);
  assert.equal(app.includes("Chapter names sourced from"), false);
  assert.equal(app.includes("No chapter names found"), false);
  assert.match(app, /Looking up chapter names…/);
  assert.match(app, /Chapter names found on\{" "\}/);
  assert.match(app, />Audible</);
  assert.match(app, /target="_blank"/);
  assert.match(app, /rel="noopener noreferrer"/);
  assert.match(app, /audibleListingUrl\(lookup\.match\.asin, lookup\.match\.region/);
  assert.match(app, /className="link lookup-alt"[^>]*>\(wrong chapter names\?\)/);
  assert.match(app, /NO_CHAPTER_NAMES_LINE/);
  assert.match(app, />Add a link</);
  assert.equal(app.includes("Couldn't find this book on Audible."), false);
  assert.equal(app.includes("Check your Downloads folder."), false);
  assert.equal(app.includes("to the right book."), false);
  assert.match(app, /function LookupCheck\(\)/);
  assert.match(app, /function LookupX\(\)/);
  assert.match(app, /<svg className="lookup-mark check" width="14" height="14"/);
  assert.match(app, /<svg className="lookup-mark miss" width="14" height="14"/);
  assert.equal(app.includes("✓"), false);
  assert.equal(app.includes("❌"), false);
  assert.match(css, /\.lookup-mark\s*\{[^}]*width:\s*14px/s);
  assert.match(css, /\.lookup-mark\.check\s*\{\s*color:\s*var\(--success\);\s*\}/);
  assert.match(css, /\.lookup-mark\.miss\s*\{\s*color:\s*var\(--danger\);\s*\}/);
  assert.match(css, /\.lookup-status\s*\{[^}]*align-items:\s*center/s);
  assert.match(css, /\.lookup-line \.lookup-alt\s*\{[^}]*font-size:\s*0\.8em/s);
  assert.match(css, /\.lookup-line \.lookup-alt\s*\{[^}]*color:\s*var\(--muted\)/s);
  const line = app.slice(app.indexOf('className="lookup-line"'), app.indexOf('className="lookup-stats"'));
  assert.equal(line.includes("lookup-stats"), false);
  assert.equal(line.includes("lookup-row"), false);
  assert.equal((line.match(/className="lookup-status"/g) ?? []).length, 1);
});

test("the found line is one row at 560px and the icons stay 14px", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator(".card").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const measured = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".card");
      if (!card) throw new Error("missing card");
      const line = document.createElement("div");
      line.className = "lookup-line";
      line.innerHTML = '<div class="lookup-status"><svg class="lookup-mark check" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7l3 3 6-6" stroke="currentColor"/></svg><span class="lookup-seg">Chapter names found on <a class="link" href="https://www.audible.com/pd/B00RDN62Z4" target="_blank" rel="noopener">Audible</a></span> <button type="button" class="link lookup-alt">(wrong chapter names?)</button></div>';
      card.appendChild(line);
      const status = line.querySelector<HTMLElement>(".lookup-status");
      const mark = status?.querySelector<HTMLElement>(".lookup-mark");
      const seg = status?.querySelector<HTMLElement>(".lookup-seg");
      const alt = status?.querySelector<HTMLElement>(".lookup-alt");
      if (!status || !mark || !seg || !alt) throw new Error("missing found line");
      const markBox = mark.getBoundingClientRect();
      const segBox = seg.getBoundingClientRect();
      const altStyle = getComputedStyle(alt);
      const segStyle = getComputedStyle(seg);
      return {
        cardWidth: card.getBoundingClientRect().width,
        statusHeight: status.getBoundingClientRect().height,
        mark: markBox.width,
        markColor: getComputedStyle(mark).color,
        aligned: Math.abs((markBox.top + markBox.height / 2) - (segBox.top + segBox.height / 2)) <= 2,
        sameRow: (() => {
          const base = (node: HTMLElement) => {
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
            node.appendChild(probe);
            const y = probe.getBoundingClientRect().top;
            probe.remove();
            return y;
          };
          return alt.getBoundingClientRect().top < segBox.bottom && Math.abs(base(seg) - base(alt)) <= 0.5;
        })(),
        altSize: altStyle.fontSize,
        segSize: segStyle.fontSize,
        altColor: altStyle.color,
        mainColor: segStyle.color,
        text: (status.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    assert.equal(measured.cardWidth, 560);
    assert.ok(measured.statusHeight <= 22, `status height ${measured.statusHeight}`);
    assert.equal(measured.mark, 14);
    assert.equal(measured.markColor, "rgb(197, 209, 106)");
    assert.equal(measured.aligned, true);
    assert.equal(measured.sameRow, true);
    assert.ok(Math.abs(parseFloat(measured.altSize) / parseFloat(measured.segSize) - 0.8) < 0.05, `alt ${measured.altSize} seg ${measured.segSize}`);
    assert.equal(measured.altColor, "rgb(183, 205, 198)");
    assert.equal(measured.mainColor, "rgb(243, 230, 204)");
    assert.equal(measured.text, "Chapter names found on Audible (wrong chapter names?)");

    await page.setViewportSize({ width: 375, height: 812 });
    const phone = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".card");
      const line = card?.querySelector<HTMLElement>(".lookup-line") ?? document.querySelector<HTMLElement>(".lookup-line");
      const bindery = document.querySelector<HTMLElement>(".bindery");
      if (!line || !bindery) throw new Error("missing status");
      line.innerHTML = '<div class="lookup-status"><svg class="lookup-mark miss" width="14" height="14" viewBox="0 0 14 14"></svg><span class="lookup-copy">Failed to find chapter names on Audible. <button type="button" class="link">Add a link</button> to source chapter names.</span></div>';
      const status = line.querySelector<HTMLElement>(".lookup-status");
      const mark = status?.querySelector<HTMLElement>(".lookup-mark");
      return {
        mark: mark?.getBoundingClientRect().width ?? 0,
        markColor: mark ? getComputedStyle(mark).color : "",
        overflow: bindery.scrollWidth - bindery.clientWidth,
        text: (status?.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    assert.equal(phone.mark, 14);
    assert.equal(phone.markColor, "rgb(240, 154, 128)");
    assert.ok(phone.overflow <= 1, `phone overflow ${phone.overflow}`);
    assert.equal(phone.text, "Failed to find chapter names on Audible. Add a link to source chapter names.");
  } finally {
    await browser.close();
  }
});
