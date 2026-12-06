import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { formatStatsDuration } from "./format.ts";
import { lookupListingDetail, type PausePoint, type RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const fixture = JSON.parse(readFileSync(new URL("../../FIX-69-fixtures/real-slowhorses.json", import.meta.url), "utf8")) as {
  totalSeconds: number;
  files: { name: string; duration: number }[];
  asin: string;
  link: string;
  book: { title: string; subtitle?: string; authors?: { name?: string }[]; narrators?: { name?: string }[]; runtimeLengthMin?: number };
  chapters: RemoteChapters;
  pauses: PausePoint[];
  expected: { chapters: { title: string; startSeconds: number }[] };
};

const LISTING = fixture.book.title;
const AUTHOR = fixture.book.authors?.[0]?.name ?? "";
const TOTAL = fixture.totalSeconds;
const ALBUM = `[Slough House 01] - ${LISTING}`;

function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...productionFiles(full));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function chapter(title: string, startSeconds: number, lengthSeconds: number) {
  return { title, startOffsetMs: Math.round(startSeconds * 1000), lengthMs: Math.round(lengthSeconds * 1000) };
}

function synthetic(runtimeSeconds: number, starts = [0], intro = 0, outro = 0): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSeconds * 1000),
    brandIntroDurationMs: Math.round(intro * 1000),
    brandOutroDurationMs: Math.round(outro * 1000),
    chapters: starts.map((start, index) => chapter(`Part ${index + 1}`, start, 30)),
  };
}

function mockListing(remote: RemoteChapters, listing: Record<string, unknown>) {
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/chapters")) return Response.json(remote);
    return Response.json(listing);
  };
  return fetchImpl;
}

async function paste(options: {
  bookTitle: string;
  author?: string;
  remote?: RemoteChapters;
  listing?: Record<string, unknown>;
  total?: number;
  pauses?: PausePoint[];
  durations?: number[];
}) {
  const total = options.total ?? TOTAL;
  return lookupListingDetail({
    input: fixture.link,
    totalSeconds: total,
    fileDurations: options.durations ?? (total === TOTAL ? fixture.files.map((file) => file.duration) : [total]),
    bookTitle: options.bookTitle,
    author: options.author ?? AUTHOR,
    pausePoints: options.pauses ?? fixture.pauses,
    fetchImpl: mockListing(options.remote ?? fixture.chapters, options.listing ?? fixture.book),
  });
}

test("the recorded files total 9h 46m", () => {
  const total = fixture.files.reduce((sum, file) => sum + file.duration, 0);
  assert.ok(Math.abs(total - 35165.137) < 0.1, String(total));
  assert.equal(formatStatsDuration(total), "9h 46m");
});

test("the album title is accepted and chapters snap onto the recording", async () => {
  const found = await paste({ bookTitle: ALBUM });
  assert.equal(found.ok, true);
  if (!found.ok) return;
  assert.equal(found.match.adjusted, true);
  assert.equal(found.match.approximate, undefined);
  assert.equal(found.match.placedAtPauses, undefined);
  assert.equal(found.match.chapters.length, 23);
  assert.deepEqual(found.match.chapters.map((item) => item.title), fixture.expected.chapters.map((item) => item.title));
  const starts = found.match.chapters.map((item) => item.startSeconds);
  fixture.expected.chapters.forEach((item, index) => {
    assert.ok(Math.abs(starts[index] - item.startSeconds) <= 1.5, `${item.title} ${starts[index]} vs ${item.startSeconds}`);
  });
  for (let index = 1; index < starts.length; index += 1) assert.ok(starts[index] > starts[index - 1]);
  const selected: Record<string, number> = {
    "Opening Credits": 0,
    "Chapter 1": 20.5,
    "Part One: Slough House": 978.3,
    "Chapter 2": 984,
    "Chapter 3": 4305.7,
    "Chapter 10": 16705.2,
    "Chapter 13": 23302.8,
    "Chapter 19": 34335.5,
    "End Credits": 35134.4,
  };
  for (const [title, start] of Object.entries(selected)) {
    const actual = found.match.chapters.find((item) => item.title === title)?.startSeconds;
    assert.ok(actual !== undefined && Math.abs(actual - start) <= 1.5, title);
  }
  const pauseTimes = fixture.pauses.map((pause) => pause.t);
  let snapped = 0;
  for (let index = 1; index < starts.length; index += 1) {
    if (pauseTimes.some((time) => Math.abs(time - starts[index]) <= 0.05)) snapped += 1;
  }
  assert.ok(snapped >= 18, String(snapped));
});

test("series forms of the same title are accepted", async () => {
  const variants = [
    LISTING,
    `${LISTING} (Slough House Thriller 1)`,
    `Slough House 01 - ${LISTING}`,
    `${LISTING}: Slough House, Book 1`,
  ];
  for (const bookTitle of variants) {
    const found = await paste({ bookTitle });
    assert.equal(found.ok, true, bookTitle);
    if (!found.ok) return;
    assert.equal(found.match.adjusted, true, bookTitle);
    assert.equal(found.match.chapters.length, 23, bookTitle);
  }
});

test("a different title or a different author inside the band is rejected without durations", async () => {
  const other = await paste({ bookTitle: "Dead Lions" });
  assert.equal(other.ok, false);
  if (other.ok) return;
  assert.equal(other.failure, "different-book");
  assert.equal(other.error, `That link is a different book ("${LISTING}" at that link; your files are "Dead Lions").`);
  assert.equal(/\d+\s*[hms]/.test(other.error), false);

  const stranger = await paste({ bookTitle: LISTING, author: "Someone Else" });
  assert.equal(stranger.ok, false);
  if (stranger.ok) return;
  assert.equal(stranger.failure, "different-book");
  assert.equal(/\d+\s*[hms]/.test(stranger.error), false);
});

test("a much shorter listing is still a different book by duration", async () => {
  const far = TOTAL - 2000;
  const remote = synthetic(far, [0, 40, 80]);
  const found = await paste({
    bookTitle: "Dead Lions",
    remote,
    listing: { title: "Other Recording", authors: [{ name: AUTHOR }] },
    pauses: [],
  });
  assert.equal(found.ok, false);
  if (found.ok) return;
  assert.equal(found.failure, "different-book");
  assert.equal(found.error, `That link is a different book (${formatStatsDuration(far)} at that link; your files are ${formatStatsDuration(TOTAL)}).`);
});

test("duration bands use a 10 minute floor on short books and 5% on long ones", async () => {
  const cases: { files: number; gap: number; band: "B" | "C" }[] = [
    { files: 3600, gap: 599, band: "B" },
    { files: 3600, gap: 601, band: "C" },
    { files: 36_000, gap: 1799, band: "B" },
    { files: 36_000, gap: 1801, band: "C" },
  ];
  const limit = Math.max(600, 36_000 * 0.05);
  assert.ok(1799 <= limit);
  assert.ok(1801 > limit);
  for (const item of cases) {
    const audible = item.files - item.gap;
    const found = await paste({
      bookTitle: "Dead Lions",
      author: "",
      total: item.files,
      durations: [item.files],
      remote: synthetic(audible),
      listing: { title: "Listed Title" },
      pauses: [],
    });
    assert.equal(found.ok, false, `${item.files} ${item.gap}`);
    if (found.ok) return;
    assert.equal(found.failure, "different-book");
    if (item.band === "B") {
      assert.equal(found.error, 'That link is a different book ("Listed Title" at that link; your files are "Dead Lions").');
    } else {
      assert.equal(found.error, `That link is a different book (${formatStatsDuration(audible)} at that link; your files are ${formatStatsDuration(item.files)}).`);
    }
  }
});

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=8000:duration=${seconds}`,
    "-af", "volume=0:enable='between(t,18,22)'",
    "-c:a", "libmp3lame", "-b:a", "24k", file,
  ], { stdio: "ignore" });
  return file;
}

async function openReady(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix69-"));
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "Interview.mp3", 40)]);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill("Sample Book");
  await page.locator("#book-author").fill("Ada Author");
  await page.getByRole("button", { name: "Add a link" }).click();
  await page.locator(".lookup-form input").waitFor();
}

test("a snapped paste says the timing was adjusted", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const remote = synthetic(100, [0, 40]);
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/chapters")) {
        await route.fulfill({ json: remote });
        return;
      }
      await route.fulfill({ json: { title: "Sample Book", authors: [{ name: "Ada Author" }] } });
    });
    await openReady(page);
    const input = page.locator(".lookup-form input");
    await input.fill("https://www.audible.com/pd/sample-book/B0TEST0069");
    await input.press("Enter");
    const line = page.locator(".lookup-line");
    await line.getByText("Chapter names found on Audible").waitFor({ timeout: 30_000 });
    assert.match(await line.innerText(), /different edition, timing adjusted/);
  } finally {
    await browser.close();
  }
});

test("production source has no fixture title, author, narrator, or ASIN", () => {
  const root = path.resolve(new URL(".", import.meta.url).pathname);
  const source = productionFiles(root).map((file) => readFileSync(file, "utf8")).join("\n");
  for (const literal of [LISTING, AUTHOR, fixture.book.narrators?.[0]?.name ?? "", fixture.asin, "Dead Lions", "Slough House"]) {
    if (!literal) continue;
    assert.equal(source.includes(literal), false, literal);
  }
});
