import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type { BookProgress, InspectResult } from "@bindery/engine";
import { chooseOutputFormat, type SourceFormat } from "../../packages/engine/src/defaults.ts";
import { bookErrorMessage, browserKind, makeErrorDetail, problemFromCode, rowProblemText, slowNote, truncatedNote } from "./copy";
import { parseLicenses, type LicenseComponent } from "./licenses-page";
import licensesSource from "../../public/licenses.txt?raw";
import { normalizeCover } from "./cover";
import { binderyError, cleanupOnce, isOfflineBundle, loadEngine } from "./engine-client";
import { acceptedDropFiles, filesFromDataTransfer, filesFromList, isAlreadyM4b, partitionExtensionless } from "./files";
import {
  BATCH_EMPTY_NOTE,
  BATCH_PICK_LABEL,
  batchPrefix,
  batchReplacesDropBox,
  batchSummary,
  filesFromDirectoryHandle,
  groupBatch,
  ALREADY_M4B_LABEL,
  BatchUndo,
  alreadyM4bLabels,
  mergeLabels,
  batchSearchState,
  seriesPosition,
  sortBySeries,
  sameOrder,
  routeDrop,
  titleFromLabel,
  type BatchStatus,
} from "./batch";
import { WAIT_NOTE, intakeAction, skipAlreadyListed, skippedFilesNote, type AudioIdentity } from "./intake";
import { LibraryScene } from "./library";
import { prepareBatchBook, type BatchPrep } from "./batch-prep";
import {
  advanceChapter,
  chapterTitle,
  foundChapterAt,
  dragOffset,
  dragShift,
  dragTargetByHeights,
  autoScrollStep,
  formatBytes,
  formatClock,
  formatEta,
  chapterStatsLine,
  estimateAudioBytes,
  holdBook,
  progressLines,
  releaseAllHeld,
  releaseHeld,
  stableEta,
  type EtaHold,
  type Hold,
} from "./format";
import {
  deleteRecent,
  formatRecentDate,
  openRecent,
  rememberFinished,
  storedBytes,
  takeRecentDownload,
} from "./recent";
import {
  LINK_PLACEHOLDER,
  RECORDING_PAUSE_LINE,
  MARKER_CHAPTER_LINE,
  showsOnlineNames,
  NO_CHAPTER_NAMES_LINE,
  PAUSE_STATUS_LINE,
  ANOTHER_EDITION_SUFFIX,
  COUNT_MATCH_LINE,
  applyLandedNames,
  applyManual,
  applyMatch,
  audibleListingUrl,
  doneChapterNote,
  emptyLookup,
  fetchListingCover,
  fetchSeriesPosition,
  type LookupStatus,
  lookupBook,
  lookupListingDetail,
  lookupSkipped,
  pausePlacementCopy,
  parseAudibleLink,
  sourceLinkLabel,
  narratorAfterDrop,
  narratorAfterEdit,
  narratorAfterMatch,
  narratorFromTags,
  noteEdited,
  planForEncode,
  reconcileAuthor,
  cachedLookup,
  lookupCacheKey,
  rememberLookup,
  retimeChapters,
  titleAfterDrop,
  titleAfterMatch,
  chapterIsWholeFile,
  withoutChapterMarker,
  shouldLookup,
  userSuppliedCover,
  withoutAudibleCover,
  type FieldSource,
  type LookupFailure,
  type LookupMatch,
  type LookupSession,
  type AudibleRegion,
} from "./lookup";
import { chaptersAtLongPauses, detectPausesInFiles, type PauseFile } from "./pauses";
import { embeddedChapters } from "./markers";
import {
  gapPairs,
  imagesFromCover,
  layoutDrop,
  groupRows,
  nextPhase,
  sameBytes,
  type ChapterRow,
  type PoolImage,
} from "./model";

/** Which book this is. File order is left out, so reordering the same files never searches again. */
function bookKey(title: string, author: string, narrator: string, durations: readonly number[]): string {
  const files = durations.map((n) => n.toFixed(3)).sort();
  return `${title.trim()}\n${author.trim()}\n${narrator.trim()}\n${files.join(",")}`;
}

function durationPart(key: string): string {
  const i = key.lastIndexOf("\n");
  return i < 0 ? key : key.slice(i + 1);
}

type Phase = "empty" | "ready" | "making" | "done";

interface BatchBook {
  id: string;
  label: string;
  files: { file: File; path: string }[];
  status: BatchStatus;
  title: string;
  author: string;
  narrator: string;
  error: string | null;
  /** Chapter-name lookup that starts as soon as the book is queued. */
  prep: "pending" | "looking" | "done";
  /** Saved by the batch run, not just made. */
  downloaded?: boolean;
  /** A chapter-name search ran and found nothing. */
  missed?: boolean;
  /** Place in the series, when the listing, tags, or folder name give one. */
  position?: number | null;
}

interface BatchStep {
  id: string;
  stage: "loading" | "loaded" | "making";
  at: number;
  busy: boolean;
}

/** Open and close slide time; matches the CSS. */
const BATCH_SLIDE_MS = 200;

/** One book is looked up at a time, top of the list first. */
const BATCH_PREP_LIMIT = 1;

/** Series order, keeping the same array when nothing moves. */
function inSeriesOrder(books: BatchBook[]): BatchBook[] {
  const sorted = sortBySeries(books);
  return sameOrder(sorted, books) ? books : sorted;
}

const BATCH_REPLACE_ASK = "Start the batch? The book you're working on will be cleared.";
type Support = "unknown" | "ok" | "no";

interface UiImage extends PoolImage {
  url: string;
}

interface DroppedImage {
  name: string;
  bytes: Uint8Array;
}

interface BookSnap {
  rows: ChapterRow<InspectResult>[];
  title: string;
  author: string;
  written: { title: string; author: string } | null;
  narrator: string;
  narratorOpen: boolean;
  narratorSource: FieldSource;
  authorSource: FieldSource;
  tagAuthor: string;
  tagNarrator: string;
  tagValues: string[];
  titleSource?: FieldSource;
  tagTitle?: string;
  audibleAuthor: string;
  year: string | undefined;
  images: UiImage[];
  coverId: string | null;
  coverChosen: boolean;
  dropped: DroppedImage[];
  missing: { track: number; total: number }[];
  dirty: boolean;
  titleHint: boolean;
  fail: string | null;
  result: { blob: Blob; bytes: number; name: string; chapters: number; chapterNote?: string; chapterSource?: "lookup" | "files" } | null;
  phase: Phase;
  shownRatio: number;
  shownChapter: number;
  coverWait: boolean;
  downloadAsked: boolean;
  archiveNote: string | null;
  coverFails: string[];
  intakeNote: string | null;
  lookup: LookupSession;
  nameFade: boolean;
  linkOpen: boolean;
  linkDraft: string;
  linkError: string | null;
  linkBusy: boolean;
  fresh: boolean;
  lookedKey: string;
  suppress: string;
  keptRecent: boolean;
  audibleSkip: string | null;
  book: { dispose: () => Promise<void> } | null;
  lastDownloadAt: number | null;
}

interface HistoryEntry {
  seq: number;
  label: "move" | "rename" | "restore";
  snap: BookSnap;
  renamedIds: string[];
  renamedTitles: [string, string][];
}

interface FileHit {
  fileIndex: number;
  code: string;
}

const IMAGE_NAME = /\.(jpe?g|png|webp|heic|heif)$/i;
const LICENSE_COMPONENTS = parseLicenses(licensesSource);
/** How long the Undo button stays after Start over, and how long it takes to fade out at the end. */
const CLEAR_UNDO_MS = 6_000;
const CLEAR_UNDO_FADE_MS = 400;
const UNSUPPORTED = "This browser can't do this. Try Chrome or Safari.";

function neededSpace(detail?: string): string | undefined {
  const match = detail && /need\s+(\d+)\s+bytes/i.exec(detail);
  if (!match) return undefined;
  return formatBytes(Number(match[1]));
}

function blocks(code: string): boolean {
  return code !== "TRUNCATED" && code !== "SKIPPED_FRAMES";
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function failureMessage(code: string, chapter?: string): string {
  if (code === "BAD_FILE" || code === "NO_VALID_FILES") return bookErrorMessage("BAD_FILE", { chapter });
  if (code === "NO_SPACE" || code === "CANCELLED") return bookErrorMessage(code);
  return bookErrorMessage("UNKNOWN");
}

function listingSource(row: ChapterRow<InspectResult>): SourceFormat {
  const mpeg = row.inspection.mpeg;
  const src: SourceFormat = {
    sampleRate: mpeg?.sampleRate || 44100,
    channels: mpeg?.channels === 1 ? 1 : 2,
    durationSeconds: row.duration,
  };
  const kbps = mpeg?.averageBitrateKbps ?? mpeg?.bitrateKbps;
  if (kbps && kbps > 0) src.bitrateKbps = kbps;
  return src;
}

export function BinderyApp() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [note, setNote] = useState<"how" | "privacy" | "recent" | "licenses" | null>(null);
  const [phase, setPhase] = useState<Phase>("empty");
  const [rows, setRows] = useState<ChapterRow<InspectResult>[]>([]);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [written, setWritten] = useState<{ title: string; author: string } | null>(null);
  const [narrator, setNarrator] = useState("");
  const [narratorOpen, setNarratorOpen] = useState(false);
  const [narratorSource, setNarratorSource] = useState<FieldSource>("none");
  const [authorSource, setAuthorSource] = useState<FieldSource>("none");
  const [year, setYear] = useState<string | undefined>();
  const [images, setImages] = useState<UiImage[]>([]);
  const [coverId, setCoverId] = useState<string | null>(null);
  const [coverChosen, setCoverChosen] = useState(false);
  const [dropped, setDropped] = useState<DroppedImage[]>([]);
  const [missing, setMissing] = useState<{ track: number; total: number }[]>([]);
  const [dirty, setDirty] = useState(false);
  const [titleHint, setTitleHint] = useState(false);
  const [fastPath, setFastPath] = useState<boolean | null>(null);
  const [support, setSupport] = useState<Support>("unknown");
  const [dragOver, setDragOver] = useState(false);
  const [fail, setFailState] = useState<string | null>(null);
  const [failDetail, setFailDetail] = useState<string | null>(null);
  function setFail(message: string | null, detail?: string | null) {
    setFailState(message);
    setFailDetail(message ? detail ?? null : null);
  }
  const [progress, setProgress] = useState<BookProgress | null>(null);
  const [shownRatio, setShownRatio] = useState(0);
  const [result, setResult] = useState<{ blob: Blob; bytes: number; name: string; chapters: number; chapterNote?: string; chapterSource?: "lookup" | "files" } | null>(null);
  const [live, setLive] = useState("");
  const [fresh, setFresh] = useState(true);
  const [coverWait, setCoverWait] = useState(false);
  const [shownChapter, setShownChapter] = useState(0);
  const [shownFound, setShownFound] = useState(-1);
  const runFound = useRef<{ title: string; startSeconds: number }[] | null>(null);
  const [downloadAsked, setDownloadAsked] = useState(false);
  const [archiveNote, setArchiveNote] = useState<string | null>(null);
  const [coverFails, setCoverFails] = useState<string[]>([]);
  const [unreadNote, setUnreadNote] = useState<string | null>(null);
  const unreadTimer = useRef<number | null>(null);
  function flashUnread(count: number) {
    if (count <= 0) return;
    if (unreadTimer.current != null) window.clearTimeout(unreadTimer.current);
    setUnreadNote(unreadLine(count));
    unreadTimer.current = window.setTimeout(() => {
      unreadTimer.current = null;
      setUnreadNote(null);
    }, 6000);
  }
  const [intakeNote, setIntakeNote] = useState<string | null>(null);
  const [recent, setRecent] = useState<{ id: string; title: string; name: string; size: number; savedAt: number; blob: Blob; thumbUrl: string | null }[]>([]);
  const [undoIds, setUndoIds] = useState<string[]>([]);
  const [recentNote, setRecentNote] = useState<string | null>(null);
  const [etaShown, setEtaShown] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancellingRef = useRef(false);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [lookup, setLookup] = useState<LookupSession>(emptyLookup);
  const [lookupHint, setLookupHint] = useState("");
  const [lookupNonce, setLookupNonce] = useState(0);
  const [nameFade, setNameFade] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [batch, setBatch] = useState<BatchBook[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchStopping, setBatchStopping] = useState(false);
  const batchStep = useRef<BatchStep | null>(null);
  const batchTick = useRef<() => void>(() => {});
  const batchFolderRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [dropCardHeight, setDropCardHeight] = useState<number | null>(null);
  const [batchOpenId, setBatchOpenId] = useState<string | null>(null);
  const batchOpenRef = useRef<string | null>(null);
  const parkedBooks = useRef(new Map<string, BookSnap>());
  const batchUndo = useRef(new BatchUndo<{ book: BatchBook; snap: BookSnap | null }>());
  const [batchUndoCount, setBatchUndoCount] = useState(0);
  /** Names of already-made M4Bs that were left out of the batch. */
  const [batchM4b, setBatchM4b] = useState<string[]>([]);
  const [batchClosingId, setBatchClosingId] = useState<string | null>(null);
  const batchClosing = useRef(false);
  const prepActive = useRef(new Set<string>());
  const batchCountRef = useRef(0);
  const queueBatchRef = useRef<(items: { file: File; path: string }[], m4b?: { file: File; path: string }[]) => void>(() => {});
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const stitchRef = useRef<HTMLButtonElement>(null);
  const focusStitch = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const howCloseRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pendingDeletes = useRef<Map<string, { timer: number; thumbUrl: string | null }>>(new Map());
  const flushDeletesRef = useRef<() => void>(() => {});
  const abortRef = useRef<AbortController | null>(null);
  const dragDepth = useRef(0);
  const urls = useRef<string[]>([]);
  const bookRef = useRef<{ dispose: () => Promise<void> } | null>(null);
  const held = useRef<(Hold<{ dispose: () => Promise<void> }> & { timer: number })[]>([]);
  const lastDownloadAt = useRef<number | null>(null);
  const etaHold = useRef<EtaHold>({ shown: null, candidate: null, since: null });
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | "zone" | null>(null);
  const listScroll = useRef(0);
  const pageScroll = useRef(0);
  const restoreScroll = useRef(false);
  const dropGen = useRef(0);
  const runRows = useRef<ChapterRow<InspectResult>[]>([]);
  const saveGate = useRef<Promise<void>>(Promise.resolve());
  const downloadAskedRef = useRef(false);
  const keptRecentRef = useRef(false);
  const phaseRef = useRef(phase);
  const rowsRef = useRef(rows);
  const lookupRef = useRef(lookup);
  const breaksAbort = useRef<AbortController | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const suppressRef = useRef("");
  const lookedKey = useRef("");
  const lookupGen = useRef(0);
  const renamedIds = useRef(new Set<string>());
  const renamedTitles = useRef(new Map<string, string>());
  const linkGen = useRef(0);
  const linkRef = useRef<HTMLInputElement>(null);
  const linkSubmitGuard = useRef(false);
  useEffect(() => {
    if (!linkOpen || linkBusy || linkDraft !== "") return;
    if (!linkError?.startsWith("That link is a different book")) return;
    linkRef.current?.focus();
  }, [linkOpen, linkBusy, linkDraft, linkError]);
  const lookupStatusRef = useRef<HTMLDivElement>(null);
  const coverGen = useRef(0);
  const coverFlights = useRef(new Map<string, Promise<Uint8Array | null>>());
  const coverCtrl = useRef<AbortController | null>(null);
  const coverInstalls = useRef(new Map<string, Promise<Uint8Array | null>>());
  const audibleSkip = useRef<string | null>(null);
  const imagesRef = useRef(images);
  const coverIdRef = useRef(coverId);
  const coverChosenRef = useRef(coverChosen);
  const droppedRef = useRef(dropped);
  const pendingClear = useRef<{ timer: number; fade: number; snap: BookSnap; seq: number } | null>(null);
  const pendingRemove = useRef<{
    timer: number;
    kind: "file" | "marker";
    row?: ChapterRow<InspectResult>;
    index: number;
    lookup: LookupSession;
    lookedKey: string;
    seq: number;
  } | null>(null);
  const [clearedUndo, setClearedUndo] = useState(false);
  const [clearedFading, setClearedFading] = useState(false);
  const [removedUndo, setRemovedUndo] = useState(false);
  const [removedMarker, setRemovedMarker] = useState(false);
  const [editing, setEditing] = useState(false);
  const [linkBox, setLinkBox] = useState<{ width: number; height: number } | null>(null);
  const [historyCount, setHistoryCount] = useState(0);
  const titleValueRef = useRef(title);
  const authorValueRef = useRef(author);
  const narratorValueRef = useRef(narrator);
  const narratorSourceRef = useRef<FieldSource>("none");
  const narratorOpenRef = useRef(narratorOpen);
  const authorSourceRef = useRef<FieldSource>("none");
  const tagAuthorRef = useRef("");
  const tagTitleRef = useRef("");
  const titleSourceRef = useRef<FieldSource>("none");
  const tagNarratorRef = useRef("");
  const tagValuesRef = useRef<string[]>([]);
  const audibleAuthorRef = useRef("");
  const pendingAuthorMatchRef = useRef<Pick<LookupMatch, "authors" | "narrators"> | null>(null);
  phaseRef.current = phase;
  rowsRef.current = rows;
  lookupRef.current = lookup;
  imagesRef.current = images;
  coverIdRef.current = coverId;
  coverChosenRef.current = coverChosen;
  droppedRef.current = dropped;
  titleValueRef.current = title;
  authorValueRef.current = author;
  narratorValueRef.current = narrator;
  narratorSourceRef.current = narratorSource;
  narratorOpenRef.current = narratorOpen;
  authorSourceRef.current = authorSource;
  const yearRef = useRef(year);
  yearRef.current = year;
  const historyRef = useRef<HistoryEntry[]>([]);
  const historySeq = useRef(0);
  const fieldSession = useRef<{ field: string; at: number } | null>(null);
  const undoLastRef = useRef<() => void>(() => {});
  const snapExtra = useRef({
    written,
    missing,
    dirty,
    titleHint,
    fail,
    result,
    shownRatio,
    shownChapter,
    coverWait,
    archiveNote,
    coverFails,
    intakeNote,
    nameFade,
    linkOpen,
    linkDraft,
    linkError,
    linkBusy,
    fresh,
  });
  snapExtra.current = {
    written,
    missing,
    dirty,
    titleHint,
    fail,
    result,
    shownRatio,
    shownChapter,
    coverWait,
    archiveNote,
    coverFails,
    intakeNote,
    nameFade,
    linkOpen,
    linkDraft,
    linkError,
    linkBusy,
    fresh,
  };

  function disposeBook(book: { dispose: () => Promise<void> }) {
    const gate = saveGate.current;
    void gate.then(() => book.dispose()).catch(() => undefined);
  }

  function resetLookup() {
    lookupGen.current += 1;
    linkGen.current += 1;
    lookedKey.current = "";
    suppressRef.current = "";
    renamedIds.current = new Set();
    renamedTitles.current = new Map();
    lookupRef.current = emptyLookup();
    setLookup(emptyLookup());
    setNameFade(false);
    setLinkOpen(false);
    setLinkDraft("");
    setLinkError(null);
    setLinkBusy(false);
    setLinkBox(null);
  }

  function dropAudibleCover() {
    const current = imagesRef.current;
    if (!current.some((img) => img.source === "audible")) return;
    for (const img of current) {
      if (img.source !== "audible") continue;
      URL.revokeObjectURL(img.url);
      urls.current = urls.current.filter((url) => url !== img.url);
    }
    const stripped = withoutAudibleCover(current, coverIdRef.current);
    let nextId = stripped.coverId;
    if (!nextId) {
      const own = stripped.images.find((img) => img.source === "embedded" || img.source === "dropped");
      if (own) nextId = own.id;
    }
    imagesRef.current = stripped.images;
    coverIdRef.current = nextId;
    setImages(stripped.images);
    setCoverId(nextId);
  }

  function rememberNarrator(next: { source: FieldSource; narrator: string; open: boolean }) {
    const changed = next.source !== narratorSourceRef.current || next.narrator !== narratorValueRef.current || next.open !== narratorOpenRef.current;
    narratorSourceRef.current = next.source;
    narratorValueRef.current = next.narrator;
    if (!changed) return;
    setNarratorSource(next.source);
    setNarrator(next.narrator);
    setNarratorOpen(next.open);
    rememberLookedKey();
  }

  function rememberLookedKey() {
    const files = rowsRef.current.filter((row) => row.included);
    lookedKey.current = bookKey(
      titleValueRef.current,
      authorValueRef.current,
      narratorValueRef.current,
      files.map((row) => row.duration),
    );
  }

  function commitAuthor(nextAuthor: { author: string; source: FieldSource }) {
    const changed = nextAuthor.author !== authorValueRef.current || nextAuthor.source !== authorSourceRef.current;
    authorValueRef.current = nextAuthor.author;
    authorSourceRef.current = nextAuthor.source;
    if (nextAuthor.source === "audible") audibleAuthorRef.current = nextAuthor.author;
    if (changed) {
      setAuthor(nextAuthor.author);
      setAuthorSource(nextAuthor.source);
    }
  }

  function reconciledAuthor(match: Pick<LookupMatch, "authors" | "narrators">) {
    return reconcileAuthor({
      author: authorValueRef.current,
      source: authorSourceRef.current,
      tagAuthor: tagAuthorRef.current,
      audibleAuthor: audibleAuthorRef.current,
      tagValues: tagValuesRef.current,
      matchAuthors: match.authors ?? [],
      matchNarrators: match.narrators ?? [],
      tagNarrator: tagNarratorRef.current,
    });
  }

  function applyMatchedPeople(match: Pick<LookupMatch, "narrator" | "authors" | "narrators" | "title" | "origin" | "breaksOnly">) {
    commitTitle(titleAfterMatch(titleSourceRef.current, titleValueRef.current, match));
    const authorFocused = document.activeElement?.id === "book-author";
    if (authorFocused) {
      pendingAuthorMatchRef.current = { authors: match.authors, narrators: match.narrators };
    } else {
      pendingAuthorMatchRef.current = null;
      commitAuthor(reconciledAuthor(match));
    }
    rememberNarrator(narratorAfterMatch(narratorSourceRef.current, narratorValueRef.current, match.narrator, tagNarratorRef.current));
    rememberLookedKey();
  }

  function flushPendingAuthor() {
    const match = pendingAuthorMatchRef.current;
    pendingAuthorMatchRef.current = null;
    if (!match) return;
    commitAuthor(reconciledAuthor(match));
    rememberLookedKey();
  }

  function commitTitle(next: { title: string; source: FieldSource }) {
    titleSourceRef.current = next.source;
    if (next.title === titleValueRef.current) return;
    titleValueRef.current = next.title;
    setTitle(next.title);
  }

  function dropAudibleNarrator() {
    commitTitle(titleAfterDrop(titleSourceRef.current, titleValueRef.current, tagTitleRef.current));
    rememberNarrator(narratorAfterDrop(narratorSourceRef.current, narratorValueRef.current, tagNarratorRef.current));
  }

  function coverSuppliedNow(): boolean {
    const embedded = rowsRef.current.some((row) => (row.inspection.tags?.pictures.length ?? 0) > 0)
      || imagesRef.current.some((img) => img.source === "embedded");
    const hasDropped = droppedRef.current.length > 0 || imagesRef.current.some((img) => img.source === "dropped");
    const chosen = imagesRef.current.find((img) => img.id === coverIdRef.current);
    const picked = coverChosenRef.current && chosen?.source !== "audible";
    return userSuppliedCover({ picked, embedded, dropped: hasDropped });
  }

  function startCover(asin: string, region: AudibleRegion): Promise<Uint8Array | null> {
    const key = `audible:${asin}`;
    const existing = coverFlights.current.get(key);
    if (existing) return existing;
    if (!coverCtrl.current || coverCtrl.current.signal.aborted) coverCtrl.current = new AbortController();
    const pending = fetchListingCover({ asin, region, signal: coverCtrl.current.signal }).catch(() => null);
    coverFlights.current.set(key, pending);
    return pending;
  }

  function resetCoverFlights() {
    coverCtrl.current?.abort();
    coverCtrl.current = new AbortController();
    coverFlights.current = new Map();
  }

  async function installAudibleCover(asin: string, bytes: Uint8Array): Promise<Uint8Array | null> {
    const key = `audible:${asin}`;
    const already = imagesRef.current.find((img) => img.id === key && img.source === "audible");
    if (already?.bytes?.length) return already.bytes;
    const inflight = coverInstalls.current.get(key);
    if (inflight) return inflight;
    const pending = (async () => {
      if (coverSuppliedNow()) return null;
      const settled = await normalizeCover("cover.jpg", bytes);
      if (!settled.ok || coverSuppliedNow()) return null;
      const engine = await loadEngine();
      if (coverSuppliedNow()) return null;
      const info = engine.readImageInfo(settled.bytes);
      if (!info || coverSuppliedNow()) return null;
      const url = URL.createObjectURL(new Blob([settled.bytes as BlobPart], { type: info.mime }));
      urls.current.push(url);
      const prev = imagesRef.current;
      for (const img of prev) {
        if (img.source !== "audible") continue;
        URL.revokeObjectURL(img.url);
        urls.current = urls.current.filter((item) => item !== img.url);
      }
      const next = [
        ...prev.filter((img) => img.source !== "audible"),
        {
          id: key,
          bytes: settled.bytes,
          name: "cover.jpg",
          url,
          width: info.width,
          height: info.height,
          mime: info.mime,
          source: "audible" as const,
        },
      ];
      imagesRef.current = next;
      if (!coverSuppliedNow()) {
        coverIdRef.current = key;
        setCoverId(key);
      }
      setImages(next);
      return settled.bytes;
    })().finally(() => {
      coverInstalls.current.delete(key);
    });
    coverInstalls.current.set(key, pending);
    return pending;
  }

  async function takePendingCover(signal: AbortSignal): Promise<void> {
    if (signal.aborted || coverSuppliedNow()) return;
    if (imagesRef.current.some((img) => img.source === "audible" && (img.bytes?.byteLength ?? 0) > 0)) return;
    const asin = lookupRef.current.match?.asin?.trim() ?? "";
    const entries = [...coverFlights.current.entries()];
    const keyed = asin ? coverFlights.current.get(`audible:${asin}`) : undefined;
    const flight = keyed ?? entries.at(-1)?.[1];
    const flightAsin = keyed ? asin : (entries.at(-1)?.[0]?.slice("audible:".length) ?? "");
    if (!flight || !flightAsin) return;
    const started = performance.now();
    const settled = flight.then((value) => ({ value }));
    const aborted = new Promise<null>((resolve) => {
      if (signal.aborted) resolve(null);
      else signal.addEventListener("abort", () => resolve(null), { once: true });
    });
    const quick = await Promise.race([
      settled,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 80)),
      aborted,
    ]);
    if (signal.aborted) return;
    let bytes: Uint8Array | null = null;
    if (quick) bytes = quick.value;
    else {
      setStatusLine("Getting cover…");
      setPhase("making");
      phaseRef.current = "making";
      const left = Math.max(0, 3000 - (performance.now() - started));
      const result = await Promise.race([
        settled,
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), left)),
        aborted,
      ]);
      setStatusLine(null);
      if (signal.aborted) return;
      bytes = result?.value ?? null;
    }
    if (bytes && !coverSuppliedNow()) await installAudibleCover(flightAsin, bytes);
  }

  function clearStaleAudible() {
    lookupGen.current += 1;
    resetCoverFlights();
    const edited = lookupRef.current.edited;
    dropAudibleNarrator();
    dropAudibleCover();
    lookedKey.current = "";
    if (edited) return;
    const next = emptyLookup();
    lookupRef.current = next;
    setLookup(next);
  }

  function releaseBook() {
    const book = bookRef.current;
    bookRef.current = null;
    if (book) disposeBook(book);
  }

  function revoke() {
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current = [];
  }

  function withUrls(next: PoolImage[]): UiImage[] {
    return next.map((img) => {
      const url = URL.createObjectURL(new Blob([img.bytes as BlobPart], { type: img.mime }));
      urls.current.push(url);
      return { ...img, url };
    });
  }

  function mergeImages(next: PoolImage[], adoptCover: string | null) {
    const extra = next.filter((img) => !images.some((have) => have.id === img.id || sameBytes(have.bytes, img.bytes)));
    if (extra.length) setImages((prev) => [...prev, ...withUrls(extra)]);
    if (!coverId && adoptCover) setCoverId(adoptCover);
  }

  function replaceImages(next: PoolImage[], nextCover: string | null) {
    revoke();
    setImages(withUrls(next));
    setCoverId(nextCover);
    setCoverChosen(false);
  }

  function announce(next: ChapterRow[]) {
    const n = next.filter((row) => row.included).length;
    setLive(n > 0 ? `${n} ${n === 1 ? "chapter" : "chapters"} added.` : "Those files can't be used.");
  }

  function applySuggestion(
    next: ChapterRow<InspectResult>[],
    sug: Awaited<ReturnType<Awaited<ReturnType<typeof loadEngine>>["suggestBook"]>>,
    inspections: readonly InspectResult[],
    pics: DroppedImage[],
  ) {
    const built = imagesFromCover(sug.cover);
    replaceImages(built.images, built.coverId);
    setRows(next);
    setDropped(pics);
    setMissing(gapPairs(
      sug.plan.chapters.map((chapter) => inspections[chapter.fileIndex]?.tags?.track),
      sug.missingTracks,
      sug.method,
    ));
    setTitle(sug.metadata.title);
    titleValueRef.current = sug.metadata.title;
    tagTitleRef.current = sug.metadata.title.trim();
    titleSourceRef.current = sug.metadata.title.trim() ? "tags" : "none";
    setAuthor(sug.metadata.author);
    authorValueRef.current = sug.metadata.author;
    const credits = sug.credits;
    tagAuthorRef.current = credits.author.trim();
    tagNarratorRef.current = (credits.narrator ?? "").trim();
    tagValuesRef.current = credits.values.slice();
    audibleAuthorRef.current = "";
    const nextAuthorSource: FieldSource = credits.author.trim() ? "tags" : "none";
    authorSourceRef.current = nextAuthorSource;
    setAuthorSource(nextAuthorSource);
    const tagged = narratorFromTags(sug.metadata.narrator);
    narratorValueRef.current = tagged.narrator;
    narratorSourceRef.current = tagged.source;
    setNarrator(tagged.narrator);
    setNarratorOpen(tagged.open);
    setNarratorSource(tagged.source);
    setYear(sug.metadata.year != null && String(sug.metadata.year) !== "" ? String(sug.metadata.year) : undefined);
    setDirty(false);
    setTitleHint(false);
    setFail(null);
    setCoverWait(false);
    resetLookup();
    setFresh(true);
    window.setTimeout(() => setFresh(false), 700);
    const phaseNext = nextPhase(next);
    setPhase(phaseNext);
    if (phaseNext === "empty" && built.coverId) setCoverWait(true);
    announce(next);
  }

  function retireBook(book: { dispose: () => Promise<void> } | null, downloadedAt: number | null) {
    if (!book) return;
    const now = performance.now();
    const planned = holdBook(held.current, book, now, downloadedAt);
    if (planned.disposeNow) {
      disposeBook(book);
      return;
    }
    const at = planned.held[planned.held.length - 1]?.at ?? now;
    const entry = {
      book,
      at,
      timer: window.setTimeout(() => {
        held.current = releaseHeld(held.current, book);
        disposeBook(book);
      }, Math.max(0, at - now)),
    };
    held.current = [...held.current, entry];
  }

  function clearBook(opts?: { keepUrls?: boolean; keepBook?: boolean }) {
    rowsRef.current = [];
    phaseRef.current = "empty";
    downloadAskedRef.current = false;
    keptRecentRef.current = false;
    const book = bookRef.current;
    const downloadedAt = lastDownloadAt.current;
    bookRef.current = null;
    lastDownloadAt.current = null;
    if (!opts?.keepBook) retireBook(book, downloadedAt);
    if (!opts?.keepUrls) revoke();
    setRows([]);
    setDropped([]);
    setImages([]);
    setCoverId(null);
    setCoverChosen(false);
    setTitle("");
    titleValueRef.current = "";
    tagTitleRef.current = "";
    titleSourceRef.current = "none";
    setAuthor("");
    setAuthorSource("none");
    authorSourceRef.current = "none";
    authorValueRef.current = "";
    tagAuthorRef.current = "";
    tagNarratorRef.current = "";
    tagValuesRef.current = [];
    audibleAuthorRef.current = "";
    pendingAuthorMatchRef.current = null;
    setNarrator("");
    setNarratorOpen(false);
    setNarratorSource("none");
    narratorValueRef.current = "";
    narratorSourceRef.current = "none";
    setYear(undefined);
    setMissing([]);
    setDirty(false);
    setFail(null);
    setResult(null);
    setPhase("empty");
    setShownRatio(0);
    setShownChapter(0);
    setCoverWait(false);
    setDownloadAsked(false);
    setArchiveNote(null);
    setCoverFails([]);
    setUnreadNote(null);
    if (unreadTimer.current != null) window.clearTimeout(unreadTimer.current);
    unreadTimer.current = null;
    setIntakeNote(null);
    resetLookup();
    setEditing(false);
    commitPendingRemove();
  }

  function commitPendingClear() {
    const pending = pendingClear.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    window.clearTimeout(pending.fade);
    pendingClear.current = null;
    setClearedUndo(false);
    setClearedFading(false);
    const held = new Set(imagesRef.current.map((img) => img.url));
    for (const entry of historyRef.current) {
      for (const img of entry.snap.images) held.add(img.url);
    }
    for (const img of pending.snap.images) {
      if (held.has(img.url)) continue;
      URL.revokeObjectURL(img.url);
      urls.current = urls.current.filter((url) => url !== img.url);
    }
    if (pending.snap.book && pending.snap.book !== bookRef.current) {
      retireBook(pending.snap.book, pending.snap.lastDownloadAt);
    }
  }

  function bookNow(): BookSnap {
    const extra = snapExtra.current;
    return {
      rows: rowsRef.current,
      title: titleValueRef.current,
      author: authorValueRef.current,
      written: extra.written,
      narrator: narratorValueRef.current,
      narratorOpen: narratorOpenRef.current,
      narratorSource: narratorSourceRef.current,
      authorSource: authorSourceRef.current,
      tagAuthor: tagAuthorRef.current,
      tagNarrator: tagNarratorRef.current,
      tagValues: tagValuesRef.current.slice(),
      titleSource: titleSourceRef.current,
      tagTitle: tagTitleRef.current,
      audibleAuthor: audibleAuthorRef.current,
      year: yearRef.current,
      images: imagesRef.current,
      coverId: coverIdRef.current,
      coverChosen: coverChosenRef.current,
      dropped: droppedRef.current,
      missing: extra.missing,
      dirty: extra.dirty,
      titleHint: extra.titleHint,
      fail: extra.fail,
      result: extra.result,
      phase: phaseRef.current,
      shownRatio: extra.shownRatio,
      shownChapter: extra.shownChapter,
      coverWait: extra.coverWait,
      downloadAsked: downloadAskedRef.current,
      archiveNote: extra.archiveNote,
      coverFails: extra.coverFails,
      intakeNote: extra.intakeNote,
      lookup: lookupRef.current,
      nameFade: extra.nameFade,
      linkOpen: extra.linkOpen,
      linkDraft: extra.linkDraft,
      linkError: extra.linkError,
      linkBusy: extra.linkBusy,
      fresh: extra.fresh,
      lookedKey: lookedKey.current,
      suppress: suppressRef.current,
      keptRecent: keptRecentRef.current,
      audibleSkip: audibleSkip.current,
      book: bookRef.current,
      lastDownloadAt: lastDownloadAt.current,
    };
  }

  function syncHistory(next: HistoryEntry[]) {
    historyRef.current = next;
    setHistoryCount(next.length);
  }

  function pushHistory(label: HistoryEntry["label"]): number {
    const seq = ++historySeq.current;
    const entry: HistoryEntry = {
      seq,
      label,
      snap: bookNow(),
      renamedIds: [...renamedIds.current],
      renamedTitles: [...renamedTitles.current],
    };
    const next = historyRef.current.length >= 50 ? historyRef.current.slice(1) : historyRef.current.slice();
    next.push(entry);
    syncHistory(next);
    return seq;
  }

  function clearHistory() {
    if (historyRef.current.length === 0) return;
    syncHistory([]);
  }

  function dropHistoryFrom(seq: number) {
    syncHistory(historyRef.current.filter((entry) => entry.seq < seq));
  }

  function beginFieldEdit(field: string) {
    const now = performance.now();
    const session = fieldSession.current;
    if (session && session.field === field && now - session.at < 1000) {
      session.at = now;
      return;
    }
    fieldSession.current = { field, at: now };
    pushHistory("rename");
  }

  function restoreBook(snap: BookSnap) {
    rowsRef.current = snap.rows;
    phaseRef.current = snap.phase;
    downloadAskedRef.current = snap.downloadAsked;
    keptRecentRef.current = snap.keptRecent;
    lookupRef.current = snap.lookup;
    imagesRef.current = snap.images;
    coverIdRef.current = snap.coverId;
    coverChosenRef.current = snap.coverChosen;
    droppedRef.current = snap.dropped;
    lookedKey.current = snap.lookedKey;
    suppressRef.current = snap.suppress;
    audibleSkip.current = snap.audibleSkip;
    narratorSourceRef.current = snap.narratorSource;
    narratorValueRef.current = snap.narrator;
    narratorOpenRef.current = snap.narratorOpen;
    authorSourceRef.current = snap.authorSource;
    tagAuthorRef.current = snap.tagAuthor;
    tagNarratorRef.current = snap.tagNarrator;
    tagValuesRef.current = snap.tagValues.slice();
    titleSourceRef.current = snap.titleSource ?? (snap.title.trim() ? "tags" : "none");
    tagTitleRef.current = snap.tagTitle ?? snap.title;
    audibleAuthorRef.current = snap.audibleAuthor;
    yearRef.current = snap.year;
    titleValueRef.current = snap.title;
    authorValueRef.current = snap.author;
    bookRef.current = snap.book;
    lastDownloadAt.current = snap.lastDownloadAt;
    setRows(snap.rows);
    setTitle(snap.title);
    setAuthor(snap.author);
    setWritten(snap.written);
    setNarrator(snap.narrator);
    setNarratorOpen(snap.narratorOpen);
    setNarratorSource(snap.narratorSource);
    setAuthorSource(snap.authorSource);
    setYear(snap.year);
    setImages(snap.images);
    setCoverId(snap.coverId);
    setCoverChosen(snap.coverChosen);
    setDropped(snap.dropped);
    setMissing(snap.missing);
    setDirty(snap.dirty);
    setTitleHint(snap.titleHint);
    setFail(snap.fail);
    setResult(snap.result);
    setPhase(snap.phase);
    setShownRatio(snap.shownRatio);
    setShownChapter(snap.shownChapter);
    setCoverWait(snap.coverWait);
    setDownloadAsked(snap.downloadAsked);
    setArchiveNote(snap.archiveNote);
    setCoverFails(snap.coverFails);
    setIntakeNote(snap.intakeNote);
    setLookup(snap.lookup);
    setNameFade(snap.nameFade);
    setLinkOpen(snap.linkOpen);
    setLinkDraft(snap.linkDraft);
    setLinkError(snap.linkError);
    setLinkBusy(snap.linkBusy);
    setFresh(snap.fresh);
  }

  /** What an Undo would visibly change: files and their names, book fields, cover, and chapter names. */
  function undoKey(snap: BookSnap, renamed: readonly (readonly [string, string])[]): string {
    return JSON.stringify([
      snap.rows.map((row) => [row.id, row.title, row.included]),
      snap.title, snap.author, snap.narrator, snap.narratorOpen, snap.year ?? "",
      snap.coverId, snap.images.length,
      snap.lookup.status === "found" ? snap.lookup.titles : null,
      renamed,
    ]);
  }

  function undoLast() {
    if (phaseRef.current === "making") return;
    // Steps that would change nothing on screen are dropped, so one Undo always does something.
    const now = undoKey(bookNow(), [...renamedTitles.current]);
    let history = historyRef.current.slice();
    while (history.length && undoKey(history[history.length - 1].snap, history[history.length - 1].renamedTitles) === now) history = history.slice(0, -1);
    const entry = history[history.length - 1];
    if (!entry) {
      syncHistory(history);
      return;
    }
    syncHistory(history.slice(0, -1));
    if (pendingRemove.current?.seq === entry.seq) {
      window.clearTimeout(pendingRemove.current.timer);
      pendingRemove.current = null;
      setRemovedUndo(false);
      setRemovedMarker(false);
    }
    if (pendingClear.current?.seq === entry.seq) {
      window.clearTimeout(pendingClear.current.timer);
      window.clearTimeout(pendingClear.current.fade);
      pendingClear.current = null;
      setClearedUndo(false);
      setClearedFading(false);
    }
    lookupGen.current += 1;
    renamedIds.current = new Set(entry.renamedIds);
    renamedTitles.current = new Map(entry.renamedTitles);
    restoreBook(entry.snap);
    setLive(entry.label === "move" ? "Undid move." : entry.label === "rename" ? "Undid rename." : "Restored.");
  }
  undoLastRef.current = undoLast;

  function undoClear() {
    const pending = pendingClear.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    window.clearTimeout(pending.fade);
    pendingClear.current = null;
    setClearedUndo(false);
    setClearedFading(false);
    lookupGen.current += 1;
    restoreBook(pending.snap);
    dropHistoryFrom(pending.seq);
    setLive("Restored.");
  }

  function commitPendingRemove() {
    const pending = pendingRemove.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingRemove.current = null;
    setRemovedUndo(false);
    setRemovedMarker(false);
  }

  function undoRemove() {
    const pending = pendingRemove.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingRemove.current = null;
    setRemovedUndo(false);
    setRemovedMarker(false);
    lookupGen.current += 1;
    if (pending.kind === "marker") {
      lookupRef.current = pending.lookup;
      lookedKey.current = pending.lookedKey;
      setLookup(pending.lookup);
      setDirty(true);
      dropHistoryFrom(pending.seq);
      setLive("Restored.");
      return;
    }
    const next = rowsRef.current.slice();
    if (pending.row) next.splice(Math.min(pending.index, next.length), 0, pending.row);
    rowsRef.current = next;
    lookupRef.current = pending.lookup;
    lookedKey.current = pending.lookedKey;
    setRows(next);
    setLookup(pending.lookup);
    setDirty(true);
    dropHistoryFrom(pending.seq);
    setLive("Restored.");
  }

  function removeFileChapter(index: number) {
    const current = rowsRef.current;
    const row = current[index];
    if (!row || phaseRef.current === "making") return;
    const includedLeft = current.some((item) => item.included && item.id !== row.id);
    if (!includedLeft) {
      commitPendingRemove();
      pendingFocus.current = "zone";
      startOver();
      return;
    }
    commitPendingRemove();
    const seq = pushHistory("restore");
    const snapshot = {
      kind: "file" as const,
      row,
      index,
      lookup: lookupRef.current,
      lookedKey: lookedKey.current,
      seq,
    };
    lookupGen.current += 1;
    const next = current.filter((item) => item.id !== row.id);
    rowsRef.current = next;
    setRows(next);
    setDirty(true);
    setLive("Removed.");
    const timer = window.setTimeout(() => commitPendingRemove(), 5_000);
    pendingRemove.current = { timer, ...snapshot };
    setRemovedMarker(false);
    setRemovedUndo(true);
    pendingFocus.current = Math.min(index, next.length - 1);
  }

  function removeFoundChapter(index: number) {
    const session = lookupRef.current;
    const match = session.match;
    const titles = session.titles;
    if (!match || !titles || phaseRef.current === "making") return;
    const current = rowsRef.current;
    const included = current.filter((row) => row.included);
    const durations = included.map((row) => row.duration);
    const total = durations.reduce((sum, n) => sum + n, 0);
    const starts = match.chapters.map((chapter) => chapter.startSeconds);
    if (chapterIsWholeFile(durations, starts, index, total)) {
      const start = starts[index] ?? 0;
      let cursor = 0;
      let target = included[Math.min(Math.max(index, 0), included.length - 1)];
      for (const file of included) {
        const end = cursor + Math.max(0, file.duration);
        if (start < end - 0.001 || file === included[included.length - 1]) {
          target = file;
          break;
        }
        cursor = end;
      }
      removeFileChapter(current.findIndex((item) => item.id === target.id));
      return;
    }
    const next = withoutChapterMarker(session, index);
    if (next === session) return;
    commitPendingRemove();
    const seq = pushHistory("restore");
    const snapshot = {
      kind: "marker" as const,
      index,
      lookup: session,
      lookedKey: lookedKey.current,
      seq,
    };
    lookupGen.current += 1;
    lookupRef.current = next;
    setLookup(next);
    setDirty(true);
    setLive("Chapter marker removed.");
    const timer = window.setTimeout(() => commitPendingRemove(), 5_000);
    pendingRemove.current = { timer, ...snapshot };
    setRemovedMarker(true);
    setRemovedUndo(true);
  }

  function reorderIncluded(from: number, to: number) {
    if (from === to || phaseRef.current === "making") return;
    const current = rowsRef.current;
    const included = current.filter((row) => row.included);
    const found = lookupRef.current;
    if (found.titles && found.match && found.titles.length === found.match.chapters.length && found.titles.length !== included.length) {
      // Found chapters that do not line up one per file: a drag moves the name, not the audio.
      if (!found.titles[from] || !found.titles[to]) return;
      pushHistory("move");
      const titles = found.titles.slice();
      const [name] = titles.splice(from, 1);
      titles.splice(to, 0, name);
      const renamed = { ...found, titles };
      lookupRef.current = renamed;
      setLookup(renamed);
      setDirty(true);
      setLive(`Moved ${name} to position ${to + 1}.`);
      return;
    }
    const moving = included[from];
    if (!moving || !included[to]) return;
    pushHistory("move");
    const nextIncluded = included.slice();
    const [moved] = nextIncluded.splice(from, 1);
    nextIncluded.splice(to, 0, moved);
    let cursor = 0;
    const next = current.map((row) => (row.included ? nextIncluded[cursor++] : row));
    rowsRef.current = next;
    setRows(next);
    setDirty(true);
    const session = lookupRef.current;
    const label = session.titles?.[from] ?? moved.title;
    if (session.titles && session.match && session.titles.length === session.match.chapters.length) {
      const order = included.map((_, index) => index);
      const [taken] = order.splice(from, 1);
      order.splice(to, 0, taken);
      const { chapters, titles } = retimeChapters(session.match.chapters, session.titles, included.map((row) => row.duration), order);
      const shifted = { ...session, titles, match: { ...session.match, chapters } };
      lookupRef.current = shifted;
      setLookup(shifted);
    }
    setLive(`Moved ${label} to position ${to + 1}.`);
  }

  function startOver() {
    if (phaseRef.current === "making") return;
    const worth = phase !== "empty" || rows.length > 0 || images.length > 0 || dropped.length > 0 || title.trim() !== "" || author.trim() !== "" || narrator.trim() !== "";
    if (!worth) return;
    commitPendingRemove();
    commitPendingClear();
    const seq = pushHistory("restore");
    const snap = historyRef.current[historyRef.current.length - 1]?.snap ?? bookNow();
    coverGen.current += 1;
    clearBook({ keepUrls: true, keepBook: true });
    // The Undo button fades for the last 400 ms of its 6 s life, then the clear is committed.
    const fade = window.setTimeout(() => setClearedFading(true), CLEAR_UNDO_MS - CLEAR_UNDO_FADE_MS);
    const timer = window.setTimeout(() => {
      window.clearTimeout(fade);
      commitPendingClear();
    }, CLEAR_UNDO_MS);
    pendingClear.current = { timer, fade, snap, seq };
    setClearedFading(false);
    setClearedUndo(true);
    setLive("Cleared.");
  }

  function reset() {
    startOver();
  }

  async function ingest(incoming: { file: File; path: string }[], mode: "replace" | "add", emptyNote: string | null = null, fresh = false) {
    commitPendingClear();
    commitPendingRemove();
    if (phaseRef.current === "making") {
      setIntakeNote(WAIT_NOTE);
      setLive(WAIT_NOTE);
      return;
    }
    let cleared = false;
    if (phaseRef.current === "done") {
      await saveGate.current;
      const action = intakeAction(
        "done",
        { downloaded: downloadAskedRef.current, saved: keptRecentRef.current },
        (message) => window.confirm(message),
      );
      if (action === "stop") return;
      clearBook();
      cleared = true;
      mode = "replace";
    }
    if (incoming.length === 0) {
      if (emptyNote) {
        setIntakeNote(emptyNote);
        setLive(emptyNote);
      }
      return;
    }
    const gen = ++dropGen.current;
    setFail(null);
    let engine: Awaited<ReturnType<typeof loadEngine>>;
    try {
      engine = await loadEngine();
    } catch {
      if (gen === dropGen.current) setFail(bookErrorMessage("UNKNOWN"));
      return;
    }
    const imagesIn = incoming.filter((item) => IMAGE_NAME.test(item.file.name));
    let audioIn = incoming.filter((item) => !IMAGE_NAME.test(item.file.name));
    let newPics: DroppedImage[] = [];
    try {
      newPics = await Promise.all(
        imagesIn.map(async (item) => ({ name: item.file.name, bytes: new Uint8Array(await item.file.arrayBuffer()) })),
      );
      const kept: DroppedImage[] = [];
      const failed: string[] = [];
      for (const item of newPics) {
        const settled = await normalizeCover(item.name, item.bytes);
        if (!settled.ok) failed.push(settled.note);
        else kept.push({ name: item.name, bytes: settled.bytes });
      }
      newPics = kept;
      if (failed.length) flashUnread(failed.length);
    } catch {
      if (gen === dropGen.current) setFail(bookErrorMessage("UNKNOWN"));
      return;
    }
    if (gen !== dropGen.current) return;
    // A batch book starts clean: no cover carried over from the book open before it.
    const baseDropped = cleared || fresh ? [] : dropped;
    const pics = mode === "add" || imagesIn.length === 0 ? [...baseDropped, ...newPics] : newPics;
    const current = mode === "replace" ? [] : rowsRef.current;
    let skipped = 0;
    if (mode === "add") {
      const filtered = skipAlreadyListed(
        audioIn.map((item) => ({
          file: item.file,
          path: item.path,
          name: item.file.name,
          size: item.file.size,
          lastModified: item.file.lastModified,
        })),
        current.map((row) => ({
          name: row.file.name,
          path: row.path,
          size: row.file.size,
          lastModified: row.file.lastModified,
        })),
      );
      audioIn = filtered.next;
      skipped = filtered.skipped;
    }
    const announceSkip = () => {
      if (skipped > 0) {
        const text = skippedFilesNote(skipped);
        setIntakeNote(text);
        setLive(text);
      } else {
        setIntakeNote(null);
      }
    };
    const split = await partitionExtensionless(audioIn);
    audioIn = split.audio;
    const sniffedRejects = split.rejected;

    if (audioIn.length === 0 && sniffedRejects.length === 0) {
      if (skipped > 0) {
        const text = skippedFilesNote(skipped);
        setIntakeNote(text);
        setLive(text);
      }
      setDropped(pics);
      if (nextPhase(current) === "empty") {
        setPhase("empty");
        setCoverWait(pics.length > 0);
        if (pics.length === 0) return;
        try {
          const sug = await engine.suggestBook(current.map((row) => row.path), current.map((row) => row.inspection), pics);
          if (gen !== dropGen.current) return;
          const built = imagesFromCover(sug.cover);
          replaceImages(built.images, built.coverId);
          if (built.coverId) setCoverWait(true);
        } catch {
          if (gen === dropGen.current && pics.length) {
            const last = pics[pics.length - 1];
            const info = engine.readImageInfo(last.bytes);
            if (info) {
              const id = crypto.randomUUID();
              const url = URL.createObjectURL(new Blob([last.bytes as BlobPart], { type: info.mime }));
              urls.current.push(url);
              setImages([{
                id, bytes: last.bytes, name: last.name, url,
                width: info.width, height: info.height, mime: info.mime, source: "dropped",
              }]);
              setCoverId(id);
            }
          }
        }
        return;
      }
      try {
        const sug = await engine.suggestBook(
          current.map((row) => row.path),
          current.map((row) => row.inspection),
          pics,
        );
        if (gen !== dropGen.current) return;
        if (current.length) pushHistory("restore");
        const built = imagesFromCover(sug.cover);
        if (dirty && coverId) mergeImages(built.images, null);
        else replaceImages(built.images, built.coverId);
      } catch {
        if (gen === dropGen.current) setFail(bookErrorMessage("UNKNOWN"));
      }
      return;
    }

    let inspections: InspectResult[] = [];
    if (audioIn.length) {
      try {
        inspections = await engine.inspectFiles(audioIn.map((item) => item.file));
      } catch {
        if (gen === dropGen.current) setFail(bookErrorMessage("UNKNOWN"));
        return;
      }
    }
    if (gen !== dropGen.current) return;
    const sniffedInspections: InspectResult[] = sniffedRejects.map(() => ({
      rejected: true,
      durationEstimate: 0,
      code: "NOT_AUDIO",
    }) as InspectResult);
    inspections = [...inspections, ...sniffedInspections];
    const freshItems = [
      ...audioIn.map((item) => ({
        id: crypto.randomUUID(),
        file: item.file,
        path: item.path || item.file.name,
      })),
      ...sniffedRejects.map((item) => ({
        id: crypto.randomUUID(),
        file: item.file,
        path: item.path || item.file.name,
      })),
    ];

    try {
      if (mode === "add" && dirty && current.length) {
        const sug = await engine.suggestBook(
          freshItems.map((item) => item.path),
          inspections,
          pics,
        );
        if (gen !== dropGen.current) return;
        if (current.length) pushHistory("restore");
        const added = layoutDrop(freshItems, inspections, sug);
        const next = groupRows([...current, ...added]);
        setRows(next);
        setDropped(pics);
        setCoverWait(false);
        const built = imagesFromCover(sug.cover);
        mergeImages(built.images, coverId ? null : built.coverId);
        setFresh(true);
        window.setTimeout(() => setFresh(false), 700);
        setPhase("ready");
        announce(next);
        announceSkip();
        return;
      }

      const items = mode === "add"
        ? [...current.map((row) => ({ id: row.id, file: row.file, path: row.path })), ...freshItems]
        : freshItems;
      const allInspections = mode === "add" ? [...current.map((row) => row.inspection), ...inspections] : inspections;
      const sug = await engine.suggestBook(
        items.map((item) => item.path),
        allInspections,
        pics,
      );
      if (gen !== dropGen.current) return;
      if (mode === "replace" || current.length === 0) clearHistory();
      else pushHistory("restore");
      applySuggestion(layoutDrop(items, allInspections, sug), sug, allInspections, pics);
      announceSkip();
    } catch {
      if (gen === dropGen.current) setFail(bookErrorMessage("UNKNOWN"));
    }
  }

  const ingestRef = useRef(ingest);
  ingestRef.current = ingest;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z") return;
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      const el = document.activeElement;
      if (el instanceof Element && el.closest("input, textarea, [contenteditable], .lookup-form")) return;
      if (historyRef.current.length === 0 || phaseRef.current === "making") return;
      event.preventDefault();
      undoLastRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    folderRef.current?.toggleAttribute("webkitdirectory", true);
  }, []);

  // The batch card takes the drop box card's place at its size, so the page doesn't shift.
  useLayoutEffect(() => {
    if (phase !== "empty" || !mainRef.current) return;
    const height = mainRef.current.offsetHeight;
    if (height && height !== dropCardHeight) setDropCardHeight(height);
  });

  // Each queued book's names and people are looked up right away, one at a time from the top.
  useEffect(() => {
    const room = BATCH_PREP_LIMIT - prepActive.current.size;
    if (room <= 0) return;
    const next = batch.filter((book) => book.prep === "pending" && !prepActive.current.has(book.id)).slice(0, room);
    if (next.length === 0) return;
    const ids = new Set(next.map((book) => book.id));
    for (const id of ids) prepActive.current.add(id);
    setBatch((prev) => prev.map((book) => (ids.has(book.id) ? { ...book, prep: "looking" } : book)));
    for (const book of next) {
      void prepBatchBook(book)
        .catch(() => null)
        .then((found) => {
          prepActive.current.delete(book.id);
          setBatch((prev) => inSeriesOrder(prev.map((item) => {
            if (item.id !== book.id) return item;
            // An open or finished book already shows its own settings.
            const fill = found && item.status === "queued" && item.id !== batchOpenRef.current && !parkedBooks.current.has(item.id);
            const seen = { prep: "done" as const, missed: found ? found.missed : item.missed, position: found?.position ?? item.position ?? null };
            return fill
              ? { ...item, ...seen, title: found.title || item.title, author: found.author, narrator: found.narrator }
              : { ...item, ...seen };
          })));
        });
    }
  }, [batch]);

  // A batch book made on its own with Stitch It counts as done; Start batch skips it.
  useEffect(() => {
    const id = batchOpenId;
    if (!id || batchRunning || phase !== "done" || !result) return;
    setBatch((prev) => prev.map((book) => (book.id === id && book.status !== "done" ? { ...book, status: "done", error: null } : book)));
  }, [batchOpenId, batchRunning, phase, result]);

  // The open book's row shows what its settings and its search say.
  useEffect(() => {
    const id = batchOpenId;
    if (!id || phase === "empty") return;
    const meta = { title: title.trim(), author: author.trim(), narrator: narrator.trim() };
    const settled = lookup.status === "found" || lookup.status === "miss";
    setBatch((prev) => {
      const book = prev.find((item) => item.id === id);
      if (!book) return prev;
      const missed = settled ? lookup.status === "miss" : book.missed;
      const next = { ...book, title: meta.title || book.title, author: meta.author, narrator: meta.narrator, missed };
      if (next.title === book.title && next.author === book.author && next.narrator === book.narrator && next.missed === book.missed) return prev;
      return prev.map((item) => (item.id === id ? next : item));
    });
  }, [batchOpenId, phase, title, author, narrator, lookup.status]);

  useEffect(() => {
    if (!batchRunning) return;
    const timer = window.setInterval(() => batchTick.current(), 400);
    return () => window.clearInterval(timer);
  }, [batchRunning]);

  useEffect(() => {
    void cleanupOnce(loadEngine);
  }, []);

  useEffect(() => {
    const onHide = () => {
      const encoding = phaseRef.current === "making";
      abortRef.current?.abort();
      if (encoding) {
        // The encode worker only notices the flag between audio pulls. A short
        // spin lets that thread close the OPFS handle before the document dies.
        const until = performance.now() + 200;
        while (performance.now() < until) { /* worker runs on another thread */ }
      }
      const books = releaseAllHeld(held.current, bookRef.current);
      for (const item of held.current) window.clearTimeout(item.timer);
      held.current = [];
      bookRef.current = null;
      const gate = saveGate.current;
      for (const book of books) void gate.then(() => book.dispose()).catch(() => undefined);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  useEffect(() => {
    let stop = false;
    void loadEngine()
      .then((engine) => engine.pipeline.capabilities())
      .then((caps) => {
        if (stop) return;
        setFastPath(caps.fastPath);
        const canStore = caps.opfs || isOfflineBundle();
        const canEncode = caps.fastPath || caps.fallback;
        setSupport(!canStore || !canEncode ? "no" : "ok");
      })
      .catch(() => {
        if (!stop) setSupport("no");
      });
    return () => {
      stop = true;
    };
  }, []);

  useEffect(() => {
    if (phase !== "making") return;
    let lock: { release: () => Promise<void> } | null = null;
    void navigator.wakeLock?.request("screen").then((sent) => {
      lock = sent;
    }).catch(() => undefined);
    return () => {
      void lock?.release();
    };
  }, [phase]);

  useEffect(() => {
    const unsaved = phase === "making" || (phase === "done" && !downloadAsked);
    if (!unsaved) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [phase, downloadAsked]);

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target == null) return;
    pendingFocus.current = null;
    if (target === "zone") {
      document.querySelector<HTMLElement>(".zone")?.focus({ preventScroll: true });
      return;
    }
    listRef.current?.querySelectorAll<HTMLElement>(":scope > .row")[target]
      ?.querySelector<HTMLButtonElement>(".remove")
      ?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (phase === "done" || phase === "empty") {
      restoreScroll.current = false;
      return;
    }
    if (!restoreScroll.current) return;
    const apply = () => {
      const el = listRef.current;
      if (el && el.scrollTop !== listScroll.current) el.scrollTop = listScroll.current;
      if (Math.abs(window.scrollY - pageScroll.current) > 1) window.scrollTo(0, pageScroll.current);
    };
    apply();
    const frame = requestAnimationFrame(apply);
    if (phase === "ready") restoreScroll.current = false;
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  useEffect(() => {
    if (phase !== "making") setIntakeNote((current) => (current === WAIT_NOTE ? null : current));
  }, [phase]);

  useEffect(() => {
    if (phase !== "making") return;
    cancelRef.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    if (phase !== "making" || cancelling) return;
    setShownRatio((prev) => Math.max(prev, progress?.fraction ?? 0));
    if (progress) setShownChapter((prev) => advanceChapter(prev, progress.chapterIndex));
  }, [phase, progress, cancelling]);

  useLayoutEffect(() => {
    if (phase !== "ready" || !focusStitch.current) return;
    focusStitch.current = false;
    cancellingRef.current = false;
    setCancelling(false);
    setStatusLine(null);
    stitchRef.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    if (!nameFade) return;
    const timer = window.setTimeout(() => setNameFade(false), 150);
    return () => window.clearTimeout(timer);
  }, [nameFade]);

  useEffect(() => {
    if (!linkOpen) return;
    linkRef.current?.focus();
  }, [linkOpen]);

  const includedRows = rows.filter((row) => row.included);
  const structureKey = includedRows.map((row) => `${row.id}:${row.duration}`).join("|");

  useEffect(() => {
    const files = includedRows;
    const durations = files.map((row) => row.duration);
    const key = bookKey(title, author, narrator, durations);
    if (suppressRef.current && suppressRef.current !== key) suppressRef.current = "";
    let session = lookupRef.current;
    if (session.manual && lookedKey.current && durationPart(lookedKey.current) !== durationPart(key)) {
      clearStaleAudible();
      session = lookupRef.current;
    }
    if (session.manual) return;
    const embedded = embeddedChapters(files.map((row) => ({ tags: row.inspection.tags, duration: row.duration })));
    if (embedded && !session.edited) {
      const markerKey = `markers:${embedded.source}:${structureKey}`;
      if (session.status === "found" && session.match?.origin === "markers" && lookedKey.current === markerKey) return;
      if (phase === "ready") {
        lookupGen.current += 1;
        const total = durations.reduce((sum, n) => sum + n, 0);
        const next = applyMatch(lookupRef.current, {
          asin: "",
          title: title.trim(),
          narrator: "",
          runtimeLengthMs: Math.round(total * 1000),
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          shifted: false,
          fileCount: files.length,
          chapters: embedded.chapters,
          region: "us",
          origin: "markers",
          markerSource: embedded.source,
        }, false);
        if (next !== lookupRef.current) {
          lookupRef.current = next;
          setLookup(next);
          setNameFade(true);
        }
        lookedKey.current = markerKey;
        setLookupHint("");
        return;
      }
    }
    const canSearch = shouldLookup({
      phase,
      title,
      author,
      titles: files.map((row) => row.title),
      edited: session.edited,
      suppressed: suppressRef.current === key,
    });
    if (!canSearch) {
      if (session.status === "looking") {
        const next = { ...session, status: session.titles ? "found" as const : "idle" as const };
        lookupRef.current = next;
        setLookup(next);
      } else if (!session.edited && session.status === "found" && lookedKey.current && lookedKey.current !== key) {
        clearStaleAudible();
      }
      return;
    }
    if (lookedKey.current === key && (session.status === "found" || session.status === "miss")) return;
    const gen = ++lookupGen.current;
    lookedKey.current = "";
    resetCoverFlights();
    setLookup((current) => (current.status === "looking" ? current : { ...current, status: "looking" }));
    setLookupHint("");
    const ctrl = new AbortController();
    let alive = true;
    const total = durations.reduce((sum, n) => sum + n, 0);
    const pauseFiles = (): PauseFile[] => rowsRef.current.filter((row) => row.included).map((row) => ({
      file: row.file,
      duration: row.duration,
      audioOffset: row.inspection.audioOffset,
      audioEnd: row.inspection.audioEnd,
    }));
    const cacheKey = lookupCacheKey(title, author, durations);
    const cached = cachedLookup(cacheKey);
    if (cached?.asin && cached.origin !== "hoopla") void startCover(cached.asin, cached.region);
    void (cached ? Promise.resolve({ match: cached, failure: null, book: null }) : lookupBook({
      title: title.trim(),
      author: author.trim(),
      narrator: narrator.trim() || undefined,
      totalSeconds: total,
      fileDurations: durations,
      fileTitles: files.map((row) => row.title),
      signal: ctrl.signal,
      sources: true,
      onStatus: (text) => {
        if (gen === lookupGen.current) setLookupHint(text || "");
      },
      detectPauses: (windows, signal, deadline) => detectPausesInFiles({
        files: pauseFiles(),
        windows,
        signal,
        deadline: deadline ?? Date.now() + 45_000,
      }),
      onAsin: (asin, region) => {
        void startCover(asin, region);
      },
    })).then(async (outcome) => {
      if (!alive || gen !== lookupGen.current) return;
      if (outcome.match && !cached && !outcome.match.breaksOnly) rememberLookup(cacheKey, outcome.match);
      if (outcome.match && !coverSuppliedNow()) {
        const flight = coverFlights.current.get(`audible:${outcome.match.asin}`);
        if (flight) {
          const bytes = await flight;
          if (!alive || gen !== lookupGen.current) return;
          if (bytes && !coverSuppliedNow()) await installAudibleCover(outcome.match.asin, bytes);
          if (!alive || gen !== lookupGen.current) return;
        }
      }
      const before = lookupRef.current;
      const stitching = phaseRef.current !== "ready";
      const filesNow = rowsRef.current.filter((row) => row.included);
      const fileTitles = filesNow.map((row) => renamedTitles.current.get(row.id) ?? row.title);
      const editedFlags = filesNow.map((row) => renamedIds.current.has(row.id));
      const next = applyLandedNames(before, outcome.match, fileTitles, editedFlags, stitching, outcome.failure, outcome.book ?? null);
      if (next !== before) {
        lookupRef.current = next;
        setLookup(next);
      }
      setLookupHint("");
      const tookNames = next.status === "found" && !!next.titles && !!next.match && next.match !== before.match && !before.manual && !stitching;
      if (tookNames && next.match) {
        applyMatchedPeople(next.match);
        setNameFade(true);
        return;
      }
      if (next.status === "miss" || (next.status === "idle" && !next.offer)) {
        const wasAudible = narratorSourceRef.current === "audible";
        if (wasAudible) dropAudibleNarrator();
        dropAudibleCover();
        if (!wasAudible) lookedKey.current = key;
      }
    });
    return () => {
      alive = false;
      ctrl.abort();
      breaksAbort.current?.abort();
      searchAbort.current?.abort();
    };
  }, [phase, title, author, narrator, structureKey, lookupNonce]);

  useEffect(() => {
    const asin = lookup.match?.asin.trim() ?? "";
    const coverKey = asin ? `audible:${asin}` : "";
    const embedded = rows.some((row) => (row.inspection.tags?.pictures.length ?? 0) > 0)
      || images.some((img) => img.source === "embedded");
    const hasDropped = dropped.length > 0 || images.some((img) => img.source === "dropped");
    const chosen = coverId ? images.find((img) => img.id === coverId) : undefined;
    const picked = coverChosen && chosen?.source !== "audible";
    const supplied = userSuppliedCover({ picked, embedded, dropped: hasDropped });

    if (supplied) {
      if (imagesRef.current.some((img) => img.source === "audible")) dropAudibleCover();
      return;
    }
    if (lookup.status === "reverted" || lookup.status === "miss" || lookup.status === "idle") {
      audibleSkip.current = null;
      if (imagesRef.current.some((img) => img.source === "audible")) dropAudibleCover();
      return;
    }
    if (lookup.status !== "found" || !asin) return;
    if (audibleSkip.current === coverKey) return;
    if (images.some((img) => img.source === "audible" && img.id === coverKey)) {
      if (coverId !== coverKey) {
        coverIdRef.current = coverKey;
        setCoverId(coverKey);
      }
      return;
    }

    const gen = ++coverGen.current;
    const ctrl = new AbortController();
    void (async () => {
      try {
        const bytes = await fetchListingCover({
          asin,
          region: lookup.match?.region ?? "us",
          signal: ctrl.signal,
        });
        if (gen !== coverGen.current) return;
        if (!bytes || lookupRef.current.status !== "found" || lookupRef.current.match?.asin !== asin) {
          dropAudibleCover();
          return;
        }
        const embeddedNow = rowsRef.current.some((row) => (row.inspection.tags?.pictures.length ?? 0) > 0)
          || imagesRef.current.some((img) => img.source === "embedded");
        const droppedNow = droppedRef.current.length > 0 || imagesRef.current.some((img) => img.source === "dropped");
        const chosenNow = imagesRef.current.find((img) => img.id === coverIdRef.current);
        const pickedNow = coverChosenRef.current && chosenNow?.source !== "audible";
        if (userSuppliedCover({ picked: pickedNow, embedded: embeddedNow, dropped: droppedNow }) || audibleSkip.current === coverKey) return;
        const settled = await normalizeCover("cover.jpg", bytes);
        if (gen !== coverGen.current) return;
        if (!settled.ok) {
          dropAudibleCover();
          return;
        }
        const engine = await loadEngine();
        if (gen !== coverGen.current) return;
        const info = engine.readImageInfo(settled.bytes);
        if (!info) {
          dropAudibleCover();
          return;
        }
        if (lookupRef.current.status !== "found" || lookupRef.current.match?.asin !== asin || audibleSkip.current === coverKey) {
          return;
        }
        const embeddedLater = rowsRef.current.some((row) => (row.inspection.tags?.pictures.length ?? 0) > 0)
          || imagesRef.current.some((img) => img.source === "embedded");
        const droppedLater = droppedRef.current.length > 0 || imagesRef.current.some((img) => img.source === "dropped");
        const chosenLater = imagesRef.current.find((img) => img.id === coverIdRef.current);
        const pickedLater = coverChosenRef.current && chosenLater?.source !== "audible";
        if (userSuppliedCover({ picked: pickedLater, embedded: embeddedLater, dropped: droppedLater })) return;
        const url = URL.createObjectURL(new Blob([settled.bytes as BlobPart], { type: info.mime }));
        urls.current.push(url);
        const prev = imagesRef.current;
        for (const img of prev) {
          if (img.source !== "audible") continue;
          URL.revokeObjectURL(img.url);
          urls.current = urls.current.filter((item) => item !== img.url);
        }
        const next = [
          ...prev.filter((img) => img.source !== "audible"),
          {
            id: coverKey,
            bytes: settled.bytes,
            name: "cover.jpg",
            url,
            width: info.width,
            height: info.height,
            mime: info.mime,
            source: "audible" as const,
          },
        ];
        imagesRef.current = next;
        coverIdRef.current = coverKey;
        setImages(next);
        setCoverId(coverKey);
      } catch {
        if (gen === coverGen.current) dropAudibleCover();
      }
    })();
    return () => {
      coverGen.current += 1;
      ctrl.abort();
    };
  }, [lookup, rows, images, dropped, coverChosen, coverId]);

  useEffect(() => {
    const enter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragOver(true);
    };
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };
    const leave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragOver(false);
    };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragOver(false);
      const phaseNow = phaseRef.current;
      const target = event.target as HTMLElement | null;
      if (phaseNow !== "making" && phaseNow !== "done" && target?.closest("[data-cover]")) return;
      void filesFromDataTransfer(event.dataTransfer).then((batch) => {
        const route = routeDrop(batch.files);
        const intoBatch = batchCountRef.current > 0 && !batchOpenRef.current && phaseRef.current === "empty";
        if (route.kind === "batch" || (intoBatch && batch.files.length > 0)) {
          queueBatchRef.current(batch.files, batch.m4b);
          return;
        }
        return ingestRef.current(batch.files, rowsRef.current.length ? "add" : "replace", batch.note);
      });
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuBtnRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      setMenuOpen(false);
      menuBtnRef.current?.focus();
    };
    const root = menuRef.current;
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next && root?.contains(next)) return;
      setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    root?.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      root?.removeEventListener("focusout", onFocusOut);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (menuOpen || note) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, .lookup-form")) return;
      setEditing(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing, menuOpen, note]);

  useLayoutEffect(() => {
    if (!note) return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtml = html.style.overflow;
    const prevBody = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    howCloseRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        flushDeletesRef.current();
        setNote(null);
        menuBtnRef.current?.focus();
        return;
      }
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = [...root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      )].filter((el, index, all) => {
        if (all.indexOf(el) !== index) return false;
        if (el.getAttribute("aria-hidden") === "true" || el.closest("[aria-hidden='true']")) return false;
        const details = el.closest("details");
        if (details && !details.open && !el.closest("summary")) return false;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        return typeof el.checkVisibility !== "function" || el.checkVisibility();
      });
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!(active instanceof Node) || !root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey) {
        if (active === first || !focusable.includes(active as HTMLElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !focusable.includes(active as HTMLElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      html.style.overflow = prevHtml;
      body.style.overflow = prevBody;
      document.removeEventListener("keydown", onKey);
    };
  }, [note]);

  useEffect(() => {
    if (note !== "recent") return;
    let gone = false;
    const created: string[] = [];
    void openRecent().then(({ books, notice }) => {
      if (gone) return;
      setRecentNote(notice);
      setRecent(books.map((book) => {
        const thumbUrl = book.thumb ? URL.createObjectURL(book.thumb) : null;
        if (thumbUrl) created.push(thumbUrl);
        return {
          id: book.id,
          title: book.title,
          name: book.name,
          size: book.size,
          savedAt: book.savedAt,
          blob: book.blob,
          thumbUrl,
        };
      }));
    }).catch(() => {
      if (!gone) setRecent([]);
    });
    return () => {
      gone = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [note]);

  function commitDelete(id: string) {
    const entry = pendingDeletes.current.get(id);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    pendingDeletes.current.delete(id);
    if (entry.thumbUrl) URL.revokeObjectURL(entry.thumbUrl);
    setUndoIds((ids) => ids.filter((item) => item !== id));
    setRecent((prev) => prev.filter((item) => item.id !== id));
    void deleteRecent(id).catch(() => undefined);
  }

  function flushPendingDeletes() {
    for (const id of [...pendingDeletes.current.keys()]) commitDelete(id);
  }
  flushDeletesRef.current = flushPendingDeletes;

  function closeDialog() {
    flushPendingDeletes();
    setNote(null);
    menuBtnRef.current?.focus();
  }

  function scheduleDelete(book: { id: string; thumbUrl: string | null }) {
    if (pendingDeletes.current.has(book.id)) return;
    const timer = window.setTimeout(() => commitDelete(book.id), 5_000);
    pendingDeletes.current.set(book.id, { timer, thumbUrl: book.thumbUrl });
    setUndoIds((ids) => ids.includes(book.id) ? ids : [...ids, book.id]);
  }

  function undoDelete(id: string) {
    const entry = pendingDeletes.current.get(id);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    pendingDeletes.current.delete(id);
    setUndoIds((ids) => ids.filter((item) => item !== id));
  }

  function retryLookup() {
    if (phaseRef.current === "making") return;
    lookedKey.current = "";
    setLookup((current) => ({ ...current, status: "looking", failure: null }));
    setLookupNonce((n) => n + 1);
  }

  async function searchOnline() {
    if (phaseRef.current === "making") return;
    const titleNow = titleValueRef.current.trim();
    if (!titleNow) {
      openDifferentLink();
      return;
    }
    const saved = lookupRef.current;
    const gen = ++lookupGen.current;
    searchAbort.current?.abort();
    breaksAbort.current?.abort();
    const ctrl = new AbortController();
    searchAbort.current = ctrl;
    resetCoverFlights();
    const looking = { ...saved, status: "looking" as const, failure: null, offer: false };
    lookupRef.current = looking;
    setLookup(looking);
    setLookupHint(PAUSE_STATUS_LINE);
    const files = rowsRef.current.filter((row) => row.included);
    const durations = files.map((row) => row.duration);
    const total = durations.reduce((sum, n) => sum + n, 0);
    const pauseFiles = (): PauseFile[] => rowsRef.current.filter((row) => row.included).map((row) => ({
      file: row.file,
      duration: row.duration,
      audioOffset: row.inspection.audioOffset,
      audioEnd: row.inspection.audioEnd,
    }));
    try {
      const outcome = await lookupBook({
        title: titleNow,
        author: authorValueRef.current.trim(),
        narrator: narratorValueRef.current.trim() || undefined,
        totalSeconds: total,
        fileDurations: durations,
        fileTitles: files.map((row) => row.title),
        signal: ctrl.signal,
        sources: true,
        onStatus: (text) => {
          if (gen === lookupGen.current && !ctrl.signal.aborted) setLookupHint(text || PAUSE_STATUS_LINE);
        },
        detectPauses: (windows, signal, deadline) => detectPausesInFiles({
          files: pauseFiles(),
          windows,
          signal,
          deadline: deadline ?? Date.now() + 45_000,
        }),
        onAsin: (asin, region) => {
          void startCover(asin, region);
        },
      });
      if (gen !== lookupGen.current || ctrl.signal.aborted) return;
      if (outcome.match && !coverSuppliedNow()) {
        const flight = coverFlights.current.get(`audible:${outcome.match.asin}`);
        if (flight) {
          const bytes = await flight;
          if (gen !== lookupGen.current || ctrl.signal.aborted) return;
          if (bytes && !coverSuppliedNow()) await installAudibleCover(outcome.match.asin, bytes);
          if (gen !== lookupGen.current || ctrl.signal.aborted) return;
        }
      }
      const filesNow = rowsRef.current.filter((row) => row.included);
      const landed = outcome.match ? outcome : { match: null, failure: "none" as const, book: null };
      const next = applyLandedNames(
        { ...saved, edited: false, status: "looking", failure: null, offer: false, manual: false },
        landed.match,
        filesNow.map((row) => row.title),
        filesNow.map(() => false),
        false,
        landed.failure,
        landed.book ?? null,
      );
      if (outcome.match) {
        lookupRef.current = saved;
        pushHistory("restore");
      }
      lookupRef.current = next;
      setLookup(next);
      setLookupHint("");
      if (next.status === "found" && next.titles && next.match) {
        applyMatchedPeople(next.match);
        setNameFade(true);
        return;
      }
      if (next.status === "miss" || (next.status === "idle" && !next.offer)) {
        const wasAudible = narratorSourceRef.current === "audible";
        if (wasAudible) dropAudibleNarrator();
        dropAudibleCover();
        if (!wasAudible) {
          lookedKey.current = bookKey(
            titleValueRef.current,
            authorValueRef.current,
            narratorValueRef.current,
            filesNow.map((row) => row.duration),
          );
        }
      }
    } finally {
      if (searchAbort.current === ctrl) searchAbort.current = null;
    }
  }

  function acceptOfferedNames() {
    const session = lookupRef.current;
    if (!session.offer || !session.match) return;
    pushHistory("restore");
    const next: LookupSession = {
      ...session,
      status: "found",
      titles: session.match.chapters.map((chapter) => chapter.title),
      offer: false,
      failure: null,
      undo: null,
    };
    lookupRef.current = next;
    setLookup(next);
    setNameFade(true);
    applyMatchedPeople(session.match);
  }

  function openReadyLink() {
    setPhase("ready");
    phaseRef.current = "ready";
    openDifferentLink();
  }

  function openDifferentLink() {
    const status = lookupStatusRef.current;
    if (status) {
      const box = status.getBoundingClientRect();
      setLinkBox({ width: box.width, height: Math.max(box.height, 18) });
    } else {
      setLinkBox(null);
    }
    linkGen.current += 1;
    setLinkBusy(false);
    setLinkDraft("");
    setLinkError(null);
    setLinkOpen(true);
  }

  function cancelDifferentLink() {
    linkGen.current += 1;
    setLinkBusy(false);
    setLinkOpen(false);
    setLinkDraft("");
    setLinkError(null);
    setLinkBox(null);
  }

  function selectLinkDraft() {
    window.setTimeout(() => {
      const input = linkRef.current;
      if (!input) return;
      input.focus();
      input.select();
    }, 0);
  }

  async function findChapterBreaks() {
    const session = lookupRef.current;
    if (!session.match || !session.match.offerBreaks || phaseRef.current === "making") return;
    breaksAbort.current?.abort();
    const ctrl = new AbortController();
    breaksAbort.current = ctrl;
    setLookupHint("Finding chapter breaks… 0%");
    const files = rowsRef.current.filter((row) => row.included);
    const total = files.reduce((sum, row) => sum + row.duration, 0);
    try {
      const found = await detectPausesInFiles({
        files: files.map((row) => ({
          file: row.file,
          duration: row.duration,
          audioOffset: row.inspection.audioOffset,
          audioEnd: row.inspection.audioEnd,
        })),
        windows: [{ start: 0, end: total }],
        signal: ctrl.signal,
        onProgress: (percent) => {
          if (!ctrl.signal.aborted) setLookupHint(`Finding chapter breaks… ${percent}%`);
        },
      });
      if (ctrl.signal.aborted || breaksAbort.current !== ctrl) return;
      const chapters = chaptersAtLongPauses(found.pauses, total);
      const match = {
        ...session.match,
        origin: "recording" as const,
        offerBreaks: false,
        placedAtPauses: false,
        approximate: true,
        chapters,
      };
      const next = applyMatch(lookupRef.current, match, phaseRef.current !== "ready");
      if (next !== lookupRef.current) {
        pushHistory("restore");
        lookupRef.current = next;
        setLookup(next);
      }
    } catch {
      /* cancelled or undecodable; keep the file-name chapters */
    } finally {
      if (breaksAbort.current === ctrl) {
        breaksAbort.current = null;
        setLookupHint("");
      }
    }
  }

  async function submitDifferentLink() {
    if (linkBusy || linkSubmitGuard.current || phaseRef.current === "making") return;
    linkSubmitGuard.current = true;
    const gen = ++linkGen.current;
    const raw = linkDraft;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const parsed = parseAudibleLink(raw);
      const coverPromise = parsed ? startCover(parsed.asin, parsed.region) : null;
      const files = rowsRef.current.filter((row) => row.included);
      const total = files.reduce((sum, row) => sum + row.duration, 0);
      const result = await lookupListingDetail({
        input: raw,
        totalSeconds: total,
        fileDurations: files.map((row) => row.duration),
        fileTitles: files.map((row) => row.title),
        bookTitle: titleValueRef.current,
        author: author.trim(),
        detectPauses: (windows, signal, deadline) => detectPausesInFiles({
          files: rowsRef.current.filter((row) => row.included).map((row) => ({
            file: row.file,
            duration: row.duration,
            audioOffset: row.inspection.audioOffset,
            audioEnd: row.inspection.audioEnd,
          })),
          windows,
          signal,
          deadline: deadline ?? Date.now() + 45_000,
        }),
      });
      if (gen !== linkGen.current) return;
      setLinkBusy(false);
      if (!result.ok) {
        if (result.failure === "invalid") {
          setLinkError("Invalid link");
          selectLinkDraft();
          return;
        }
        if (result.failure === "edition" || result.failure === "different-book") {
          setLinkError(result.error);
          if (result.failure === "different-book") {
            setLinkDraft("");
          } else {
            selectLinkDraft();
          }
          return;
        }
        const before = lookupRef.current;
        if (!before.edited && before.status !== "reverted") {
          const failure: LookupFailure = result.failure;
          const next = before.match
            ? { ...before, failure }
            : applyMatch(before, null, false, failure);
          lookupRef.current = next;
          setLookup(next);
        }
        setLinkOpen(false);
        setLinkDraft("");
        setLinkError(null);
        setLinkBox(null);
        return;
      }
      const next = applyManual(lookupRef.current, result.match);
      if (coverPromise && parsed && !coverSuppliedNow()) {
        const bytes = await coverPromise;
        if (gen !== linkGen.current) return;
        if (bytes && !coverSuppliedNow()) await installAudibleCover(parsed.asin, bytes);
      }
      if (gen !== linkGen.current) return;
      if (next !== lookupRef.current) {
        snapExtra.current = {
          ...snapExtra.current,
          linkOpen: false,
          linkDraft: "",
          linkError: null,
          linkBusy: false,
        };
        pushHistory("restore");
        lookupGen.current += 1;
        lookupRef.current = next;
        setLookup(next);
        setNameFade(true);
        applyMatchedPeople(result.match);
      }
      setLinkOpen(false);
      setLinkDraft("");
      setLinkError(null);
      setLinkBox(null);
    } finally {
      linkSubmitGuard.current = false;
    }
  }

  function openPicker() {
    fileRef.current?.click();
  }

  async function onPick(list: FileList | null) {
    if (!list || list.length === 0) return;
    const batch = await filesFromList(list);
    await ingest(batch.files, rows.length ? "add" : "replace", batch.note);
    if (fileRef.current) fileRef.current.value = "";
    if (folderRef.current) folderRef.current.value = "";
  }

  async function make() {
    const included = rows.filter((row) => row.included);
    if (included.length === 0 || support === "no") return;
    setEditing(false);
    const controller = new AbortController();
    abortRef.current = controller;
    cancellingRef.current = false;
    setCancelling(false);
    try {
      await takePendingCover(controller.signal);
    } catch {
      setStatusLine(null);
    }
    if (controller.signal.aborted) {
      setStatusLine(null);
      setShownRatio(0);
      if (phaseRef.current === "making") {
        setPhase("ready");
        phaseRef.current = "ready";
      }
      return;
    }
    const writtenTitle = title.trim() || "Untitled";
    const writtenAuthor = author.trim();
    setWritten({ title: writtenTitle, author: writtenAuthor });
    if (listRef.current) listScroll.current = listRef.current.scrollTop;
    pageScroll.current = window.scrollY;
    restoreScroll.current = true;
    releaseBook();
    setFail(null);
    setIntakeNote(null);
    setArchiveNote(null);
    setResult(null);
    setShownRatio(0);
    setShownChapter(0);
    setProgress(null);
    etaHold.current = { shown: null, candidate: null, since: null };
    setEtaShown(null);
    setPhase("making");
    phaseRef.current = "making";
    lookupGen.current += 1;
    setLive("Making the audiobook.");
    runRows.current = included;
    setShownFound(-1);
    const chosen = imagesRef.current.find((img) => img.id === coverIdRef.current)
      ?? imagesRef.current.find((img) => img.source === "audible");
    abortRef.current = controller;
    const hits: FileHit[] = [];
    const session = lookupRef.current;
    const plan = planForEncode(
      included.map((row, index) => ({ fileIndex: index, title: row.title.trim() || row.name })),
      session.status === "found" ? session.match : null,
      session.status === "found" ? session.titles : null,
    );
    runFound.current = plan.found?.chapters.length ? plan.found.chapters : null;
    try {
      const forced = (globalThis as { __STITCH_FORCE_MAKE__?: { code?: string; message?: string; detail?: string } }).__STITCH_FORCE_MAKE__;
      if (forced) {
        delete (globalThis as { __STITCH_FORCE_MAKE__?: unknown }).__STITCH_FORCE_MAKE__;
        const error = new Error(forced.message || "Forced");
        error.name = "BinderyError";
        Object.assign(error, { code: forced.code || "INTERNAL", detail: forced.detail });
        throw error;
      }
      const engine = await loadEngine();
      const made = await engine.pipeline.createBook({
        files: included.map((row) => row.file),
        inspections: included.map((row) => row.inspection),
        plan,
        metadata: {
          title: writtenTitle,
          author: writtenAuthor,
          narrator: narratorOpen && narrator.trim() ? narrator.trim() : undefined,
          year,
          genre: "Audiobook",
        },
        cover: chosen ? chosen.bytes : null,
        filename: engine.outputFilename(writtenTitle, writtenAuthor || undefined),
        onProgress: (info) => {
          if (cancellingRef.current) return;
          setProgress(info);
          const playing = runFound.current && info.phase !== "preparing" ? foundChapterAt(runFound.current, info.decodedSeconds) : -1;
          if (playing >= 0) setShownFound((prev) => Math.max(prev, playing));
          if (info.etaSeconds != null) {
            const next = stableEta(etaHold.current, formatEta(info.etaSeconds), performance.now());
            etaHold.current = next;
            setEtaShown(next.shown);
          }
          if (info.encoder === "ffmpeg") setFastPath(false);
        },
        onRejected: (rejected) => {
          for (const hit of rejected) hits.push({ fileIndex: hit.fileIndex, code: hit.code });
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        await made.dispose();
        setPhase("ready");
        setShownRatio(0);
        return;
      }
      const problems = [...hits, ...made.rejected.map((hit) => ({ fileIndex: hit.fileIndex, code: hit.code }))];
      const warnings = made.warnings.map((hit) => ({ fileIndex: hit.fileIndex, code: hit.code }));
      const nextRows = markFileProblems(rows, included, problems, warnings);
      setRows(nextRows);
      const blocking = problems.filter((hit) => blocks(hit.code));
      if (blocking.length) {
        await made.dispose();
        const first = blocking.find((hit) => hit.code === "BAD_FILE") ?? blocking[0];
        const message = failureMessage(first.code, included[first.fileIndex]?.title);
        setFail(message);
        const phaseNext = nextPhase(nextRows);
        setPhase(phaseNext);
        if (phaseNext === "empty" && coverId) setCoverWait(true);
        setShownRatio(0);
        setLive(message);
        return;
      }
      bookRef.current = made;
      setShownRatio(1);
      const coverBlob = chosen?.bytes ? new Blob([chosen.bytes as BlobPart], { type: chosen.mime }) : null;
      const saving = rememberFinished({
        title: writtenTitle,
        name: made.filename,
        size: made.file.size,
        blob: made.file,
        cover: coverBlob,
      }).then((saved) => {
        if (saved.ok) keptRecentRef.current = true;
        else setArchiveNote(saved.notice);
      });
      saveGate.current = saving.then(() => undefined, () => undefined);
      window.setTimeout(() => {
        setResult({
          blob: made.file,
          bytes: made.file.size,
          name: made.filename,
          chapters: made.chapters.length,
          chapterNote: made.chapterSource === "files" ? undefined : (doneChapterNote(made.chapterSource) || undefined),
          chapterSource: made.chapterSource,
        });
        setPhase("done");
        setLive("Audiobook ready.");
      }, 250);
    } catch (err) {
      if (controller.signal.aborted || binderyError(err)?.code === "CANCELLED") {
        setPhase("ready");
        setShownRatio(0);
        return;
      }
      const info = binderyError(err);
      const named = err instanceof Error ? err.name : "";
      const code = info?.code ?? (named === "DataCloneError" ? "INTERNAL" : "UNKNOWN");
      if (code === "UNSUPPORTED_BROWSER") {
        setSupport("no");
        setPhase("ready");
        setShownRatio(0);
        return;
      }
      console.error(err);
      let nextRows = rows;
      if (hits.length) nextRows = markFileProblems(rows, included, hits, []);
      else if (info?.fileIndex != null) {
        nextRows = markFileProblems(rows, included, [{ fileIndex: info.fileIndex, code }], []);
      }
      setRows(nextRows);
      const chapter = info?.fileIndex != null ? included[info.fileIndex]?.title : hits[0] ? included[hits[0].fileIndex]?.title : undefined;
      const message = code === "NO_SPACE"
        ? bookErrorMessage("NO_SPACE", { size: neededSpace(info?.detail) })
        : failureMessage(code, chapter);
      const devMessage = info?.message || (err instanceof Error ? err.message : "Unknown error");
      setFail(message, makeErrorDetail(code, devMessage, info?.detail));
      const phaseNext = nextPhase(nextRows);
      setPhase(phaseNext);
      if (phaseNext === "empty" && coverId) setCoverWait(true);
      setShownRatio(0);
      setLive(message);
    }
  }

  function cancel() {
    if (cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    setStatusLine(null);
    setLive("Cancelling…");
    focusStitch.current = true;
    abortRef.current?.abort();
  }

  async function attachImage(file: File) {
    let engine: Awaited<ReturnType<typeof loadEngine>>;
    try {
      engine = await loadEngine();
    } catch {
      setFail(bookErrorMessage("UNKNOWN"));
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const settled = await normalizeCover(file.name, bytes);
    if (!settled.ok) {
      flashUnread(1);
      return;
    }
    const info = engine.readImageInfo(settled.bytes);
    if (!info) {
      flashUnread(1);
      return;
    }
    pushHistory("restore");
    const id = crypto.randomUUID();
    const url = URL.createObjectURL(new Blob([settled.bytes as BlobPart], { type: info.mime }));
    urls.current.push(url);
    setImages((prev) => [
      ...prev,
      { id, bytes: settled.bytes, name: file.name, url, width: info.width, height: info.height, mime: info.mime, source: "dropped" },
    ]);
    setDropped((prev) => [...prev, { name: file.name, bytes: settled.bytes }]);
    setCoverId(id);
    setCoverChosen(true);
    setDirty(true);
  }

  function pickBatchFolder() {
    // Set only when used, so the main folder input stays the page's one folder picker.
    batchFolderRef.current?.toggleAttribute("webkitdirectory", true);
    batchFolderRef.current?.click();
  }

  function openBatchPicker() {
    setMenuOpen(false);
    const picker = (window as unknown as { showDirectoryPicker?: (options?: unknown) => Promise<Parameters<typeof filesFromDirectoryHandle>[0]> }).showDirectoryPicker;
    if (typeof picker !== "function") {
      pickBatchFolder();
      return;
    }
    picker.call(window, { mode: "read" }).then(
      async (handle) => queueBatch(await filesFromDirectoryHandle(handle)),
      (err: unknown) => {
        if ((err as { name?: string } | null)?.name !== "AbortError") pickBatchFolder();
      },
    );
  }

  async function onBatchPick(list: FileList | null) {
    if (!list || list.length === 0) return;
    const picked = await filesFromList(list);
    queueBatch(picked.files, picked.m4b);
    if (batchFolderRef.current) batchFolderRef.current.value = "";
  }

  function queueBatch(items: { file: File; path: string }[], m4b: { file: File; path: string }[] = []) {
    // Already-made M4Bs are named on the batch card, not queued as books.
    const made = new Map<string, { file: File; path: string }>();
    for (const item of [...m4b, ...items]) if (isAlreadyM4b(item.path, item.file.name)) made.set(item.path || item.file.name, item);
    const usable = acceptedDropFiles(items.filter((item) => !isAlreadyM4b(item.path, item.file.name)));
    const groups = groupBatch(usable);
    const labels = alreadyM4bLabels([...made.values()], usable);
    if (labels.length && (groups.length > 0 || batchCountRef.current > 0)) {
      setBatchM4b((prev) => mergeLabels(prev, labels));
      if (groups.length === 0) {
        setLive(`${ALREADY_M4B_LABEL}: ${labels.join(", ")}`);
        return;
      }
    }
    if (groups.length === 0) {
      setIntakeNote(BATCH_EMPTY_NOTE);
      setLive(BATCH_EMPTY_NOTE);
      return;
    }
    const books: BatchBook[] = groups.map((group) => ({
      id: crypto.randomUUID(),
      label: group.label,
      files: group.files,
      status: "queued",
      title: titleFromLabel(group.label),
      author: "",
      narrator: "",
      error: null,
      prep: "pending",
      position: seriesPosition([group.label]),
    }));
    setBatch((prev) => inSeriesOrder([...prev, ...books]));
    setLive(books.length === 1 ? "1 book added to the batch." : `${books.length} books added to the batch.`);
  }

  queueBatchRef.current = queueBatch;
  batchCountRef.current = batch.length;

  async function prepBatchBook(book: BatchBook): Promise<BatchPrep> {
    const engine = await loadEngine();
    return prepareBatchBook<InspectResult, Awaited<ReturnType<typeof engine.suggestBook>>>(book.files, book.label, {
      inspect: (files) => engine.inspectFiles(files),
      suggest: (paths, inspections) => engine.suggestBook(paths, inspections, []),
      lookup: (options) => lookupBook(options),
      detectPauses: (rows) => (windows, signal, deadline) => detectPausesInFiles({
        files: rows.map((row) => ({
          file: row.file,
          duration: row.duration,
          audioOffset: row.inspection.audioOffset,
          audioEnd: row.inspection.audioEnd,
        })),
        windows,
        signal,
        deadline: deadline ?? Date.now() + 45_000,
      }),
      cached: (key) => cachedLookup(key),
      remember: (key, match) => rememberLookup(key, match),
      seriesPosition: (match, signal) => fetchSeriesPosition({ asin: match.asin, region: match.region, signal }),
    });
  }

  function startBatch() {
    if (batchRunning) return;
    if (phaseRef.current === "making") {
      setIntakeNote(WAIT_NOTE);
      setLive(WAIT_NOTE);
      return;
    }
    if (phaseRef.current === "ready" && rowsRef.current.length > 0 && !window.confirm(BATCH_REPLACE_ASK)) return;
    batchStep.current = null;
    setBatchStopping(false);
    setBatchRunning(true);
  }

  function retryBatchBook(id: string) {
    setBatch((prev) => prev.map((book) => (book.id === id ? { ...book, status: "queued", error: null } : book)));
  }

  function removeBatchBook(id: string) {
    const book = batch.find((item) => item.id === id);
    if (!book || book.status === "working") return;
    if (batchOpenRef.current === id) closeOpenBook();
    // Kept settings stay with the removed book until it can no longer be undone.
    const snap = parkedBooks.current.get(id) ?? null;
    parkedBooks.current.delete(id);
    const dropped = batchUndo.current.push({ book, snap });
    for (const old of dropped) if (old.snap?.book) disposeBook(old.snap.book);
    setBatchUndoCount(batchUndo.current.size);
    setBatch((prev) => prev.filter((item) => item.id !== id));
  }

  function undoBatch() {
    if (batchRunning) return;
    const last = batchUndo.current.pop();
    setBatchUndoCount(batchUndo.current.size);
    if (!last) return;
    if (last.snap) parkedBooks.current.set(last.book.id, last.snap);
    setBatch((prev) => (prev.some((item) => item.id === last.book.id) ? prev : inSeriesOrder([...prev, last.book])));
    setLive(`${last.book.title || last.book.label} is back in the batch.`);
  }

  function forgetBatchUndo() {
    for (const old of batchUndo.current.clear()) if (old.snap?.book) disposeBook(old.snap.book);
    setBatchUndoCount(0);
  }

  function clearBatch() {
    if (batchRunning) return;
    batchStep.current = null;
    if (batchOpenRef.current) closeOpenBook();
    for (const id of [...parkedBooks.current.keys()]) dropParked(id);
    forgetBatchUndo();
    setBatchM4b([]);
    setBatch([]);
  }

  function dropParked(id: string) {
    const snap = parkedBooks.current.get(id);
    parkedBooks.current.delete(id);
    if (snap?.book) disposeBook(snap.book);
  }

  /** Keep the open book's settings with it and empty the editor for the next one. */
  function parkOpenBook() {
    const id = batchOpenRef.current;
    if (!id || phaseRef.current === "making") return;
    commitPendingRemove();
    commitPendingClear();
    dropGen.current += 1;
    coverGen.current += 1;
    lookupGen.current += 1;
    parkedBooks.current.set(id, bookNow());
    clearHistory();
    clearBook({ keepUrls: true, keepBook: true });
    batchOpenRef.current = null;
    setBatchOpenId(null);
  }

  function closeOpenBook() {
    const id = batchOpenRef.current;
    if (!id) return;
    if (phaseRef.current === "making") return;
    parkOpenBook();
  }

  /** Put a batch book in the editor: its kept settings, or its files loaded fresh. */
  async function openBatchBook(book: BatchBook): Promise<void> {
    if (batchOpenRef.current === book.id) return;
    parkOpenBook();
    if (batchOpenRef.current) return;
    batchOpenRef.current = book.id;
    setBatchOpenId(book.id);
    const snap = parkedBooks.current.get(book.id);
    if (snap) {
      parkedBooks.current.delete(book.id);
      // Image links of a kept book may have been released while another book was open.
      restoreBook({ ...snap, images: withUrls(snap.images) });
      return;
    }
    await ingest(book.files, "replace", null, true);
    if (batchOpenRef.current !== book.id || phaseRef.current === "empty") return;
    if (!titleValueRef.current.trim()) commitTitle({ title: titleFromLabel(book.label), source: "none" });
  }

  /** Lets the open book slide shut before its settings are put away. */
  function afterBatchClose(then: () => void) {
    const id = batchOpenRef.current;
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!id || phaseRef.current === "empty" || still) {
      then();
      return;
    }
    batchClosing.current = true;
    setBatchClosingId(id);
    window.setTimeout(() => {
      batchClosing.current = false;
      setBatchClosingId(null);
      then();
    }, BATCH_SLIDE_MS);
  }

  function toggleBatchBook(id: string) {
    if (batchRunning || phaseRef.current === "making" || batchClosing.current) return;
    if (batchOpenRef.current === id) {
      afterBatchClose(closeOpenBook);
      return;
    }
    const book = batch.find((item) => item.id === id);
    if (book) afterBatchClose(() => void openBatchBook(book));
  }

  // Runs one queued book at a time through the normal flow: load, wait for
  // chapter names, Stitch It, download. Reads this render's state each tick.
  batchTick.current = () => {
    const step = batchStep.current;
    if (step?.busy) return;
    const now = Date.now();
    const patch = (id: string, change: Partial<BatchBook>) =>
      setBatch((prev) => prev.map((book) => (book.id === id ? { ...book, ...change } : book)));
    const settle = (id: string, change: Partial<BatchBook>, stop = false) => {
      patch(id, change);
      batchStep.current = null;
      if (stop || batchStopping) {
        setBatchRunning(false);
        setBatchStopping(false);
      }
    };
    if (!step) {
      if (batchStopping) {
        setBatchRunning(false);
        setBatchStopping(false);
        return;
      }
      const next = batch.find((book) => book.status === "queued");
      if (!next) {
        setBatchRunning(false);
        if (batch.length) setLive(`Batch finished. ${batchSummary(batch)}.`);
        return;
      }
      if (phaseRef.current === "making") return;
      const started: BatchStep = { id: next.id, stage: "loading", at: now, busy: true };
      batchStep.current = started;
      patch(next.id, { status: "working", error: null });
      // Each book is made with its own kept settings, or loaded fresh if never opened.
      void openBatchBook(next).finally(() => {
        started.stage = "loaded";
        started.at = Date.now();
        started.busy = false;
      });
      return;
    }
    const book = batch.find((item) => item.id === step.id);
    if (!book) {
      batchStep.current = null;
      return;
    }
    if (step.stage === "loaded") {
      if (phase === "done") {
        // A finished book that wasn't downloaded was kept: pause and leave this one queued.
        settle(book.id, { status: "queued" }, true);
        return;
      }
      if (phase !== "ready") {
        if (now - step.at > 4000) settle(book.id, { status: "failed", error: fail ?? "No audio found." });
        return;
      }
      if (!title.trim() && book.label) {
        commitTitle({ title: titleFromLabel(book.label), source: "none" });
        step.at = now;
        return;
      }
      if (lookup.status === "looking" || linkBusy) {
        step.at = now;
        return;
      }
      if (now - step.at < 1500) return;
      step.stage = "making";
      step.busy = true;
      void make().finally(() => {
        step.busy = false;
        step.at = Date.now();
      });
      return;
    }
    if (step.stage === "making") {
      if (phase === "making") return;
      if (phase === "done" && result) {
        download();
        settle(book.id, { status: "done", error: null, downloaded: true });
        return;
      }
      if (now - step.at < 600) return;
      const cancelled = cancellingRef.current;
      settle(book.id, { status: "failed", error: cancelled ? "Cancelled." : fail ?? "Couldn't make this book." }, cancelled);
    }
  };

  function download() {
    if (!result) return;
    try {
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      lastDownloadAt.current = performance.now();
      downloadAskedRef.current = true;
      setDownloadAsked(true);
      const openBook = batchOpenRef.current;
      if (openBook) setBatch((prev) => prev.map((book) => (book.id === openBook ? { ...book, downloaded: true } : book)));
      setFail(null);
      clearHistory();
    } catch {
      downloadAskedRef.current = false;
      setDownloadAsked(false);
      setFail("Couldn't save the file. Try again.");
    }
  }

  const included = rows.filter((row) => row.included);
  const totalSeconds = included.reduce((sum, row) => sum + row.duration, 0);
  const chapterCount = lookup.status === "found" && lookup.titles ? lookup.titles.length : included.length;
  const sourceCopy = lookup.status === "found" && lookup.match && (lookup.match.placedAtPauses || lookup.match.origin === "hoopla" || lookup.match.origin === "musicbrainz")
    ? pausePlacementCopy(lookup.match, author)
    : null;
  const audibleBook = { title: lookup.match?.title || title, author };
  // The exact listing the names came from; a match with no listing shows its source as plain text.
  const audibleHref = lookup.match && lookup.match.listed !== false
    ? audibleListingUrl(lookup.match.asin, lookup.match.region, audibleBook)
    : null;
  const audibleLabel = lookup.match && audibleHref
    ? sourceLinkLabel(lookup.match.title || title, lookup.match.narrator, "Audible")
    : "";
  const bitrate = included.length > 0 ? chooseOutputFormat(included.map(listingSource)).bitrate : 0;
  const statsLine = chapterStatsLine(chapterCount, totalSeconds, estimateAudioBytes(totalSeconds, bitrate));
  const cover = images.find((img) => img.id === coverId) ?? null;
  const gallery = images.length > 1 ? images : [];
  const pct = Math.min(99, Math.floor(shownRatio * 100));
  const showPct = shownRatio > 0;
  const chapterNow = progress && Number.isFinite(progress.chapterIndex) ? progress.chapterIndex + 1 : 0;
  const statusN = Math.max(shownChapter, chapterNow);
  const undoNow = historyCount > 0 ? undoKey(bookNow(), [...renamedTitles.current]) : "";
  const canUndo = historyCount > 0 && historyRef.current.some((entry) => undoKey(entry.snap, entry.renamedTitles) !== undoNow);
  const foundNow = runFound.current && shownFound >= 0 ? runFound.current : null;
  const batchInPlace = batchReplacesDropBox(batch, phase, batchOpenId != null);
  const showMain = !batchInPlace;
  const batchIndex = batchRunning ? batch.findIndex((book) => book.status === "working") : -1;
  const batchLead = batchIndex >= 0 ? batchPrefix(batchIndex, batch.length) : "";
  const lines = progressLines({
    hasProgress: progress != null,
    title: foundNow ? foundNow[shownFound]?.title ?? "" : chapterTitle(runRows.current, statusN),
    n: foundNow ? shownFound + 1 : statusN,
    total: foundNow ? foundNow.length : progress?.chapterCount ?? 0,
    pct,
    eta: etaShown,
  });

  const notes: string[] = [];
  if (phase !== "making" && phase !== "done" && support === "no") notes.push(UNSUPPORTED);
  if (phase === "ready" && included.length > 0 && support !== "no") {
    const slow = slowNote(fastPath, browserKind(navigator.userAgent), totalSeconds);
    if (slow) notes.push(slow);
    for (const gap of missing) notes.push(`Track ${gap.track} of ${gap.total} is missing.`);
    const cut = truncatedNote(rows.filter((row) => row.included && row.problem === "truncated").length);
    if (cut) notes.push(cut);
  }
  if (phase === "making" && fastPath === false) {
    const slow = slowNote(false, browserKind(navigator.userAgent), totalSeconds);
    if (slow) notes.push(slow);
  }
  if (intakeNote) notes.push(intakeNote);

  // The book editor. It fills the main card, or opens inside its row in a batch.
  const cardBody = (
    <>
          {phase === "empty" ? (
            <>
              <div
                className={dragOver ? "zone hot" : "zone"}
                role="button"
                tabIndex={0}
                aria-label="Drop MP3s, cover art, or folders, or press Enter to choose files"
                onClick={() => openPicker()}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  openPicker();
                }}
              >
                <BookIcon />
                <div className="lead">{dragOver ? "Release to add" : "Drop MP3s, cover art, or folders"}</div>
                {coverWait ? (
                  <div className="cover-added">
                    {cover ? <img src={cover.url} alt="" /> : null}
                    <p>Cover added. Add the MP3s.</p>
                  </div>
                ) : null}
              </div>
              {rows.some((row) => !row.included) ? (
                <div className="rejects">
                  {rows.filter((row) => !row.included).map((row) => (
                    <div className="row bad" key={row.id}>
                      <span className="handle-gap" />
                      <span className="idx" />
                      <span className="name" title={row.name}>{row.name}</span>
                      <span className="len">{rowProblemText(row.problem ?? "bad-file")}</span>
                      <button
                        type="button"
                        className="remove"
                        aria-label={`Remove ${row.name}`}
                        onClick={() => {
                          setRows(rows.filter((item) => item.id !== row.id));
                          setLive(`Removed ${row.name}.`);
                        }}
                      >
                        <XIcon />
                      </button>
                      <p className="bad-line" title={rowProblemText(row.problem ?? "bad-file")}><span>{rowProblemText(row.problem ?? "bad-file")}</span></p>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : phase === "done" && result ? (
            <div className="summary">
              <div className={cover ? "summary-cover" : "summary-cover empty"}>
                {cover ? <img src={cover.url} alt="" /> : null}
              </div>
              <div className="summary-copy">
                <div className="summary-title">{written?.title || "Untitled"}</div>
                <div className="summary-meta num">
                  {[written?.author, formatBytes(result.bytes), `${result.chapters} ${result.chapters === 1 ? "chapter" : "chapters"}`].filter(Boolean).join(" · ")}
                </div>
              </div>
            </div>
          ) : (
            <div className={phase === "making" ? "list-block locked" : "list-block"}>
              <h2 className="section-head">Chapters</h2>
              <div className="list-toolbar">
                <button type="button" className="text-btn" onClick={openPicker}>+ Add more files</button>
                {phase !== "making" ? (
                  <div className="toolbar-actions" data-history={historyCount}>
                    {historyCount > 0 && canUndo ? (
                      <button type="button" className="text-btn" onClick={undoLast} disabled={phase === "done"}>Undo</button>
                    ) : null}
                    {editing ? (
                      <>
                        <button type="button" className="text-btn danger" onClick={startOver}>Delete All</button>
                        <button type="button" className="icon-btn" aria-label="Done editing" onClick={() => setEditing(false)}>
                          <SmallCheck />
                        </button>
                      </>
                    ) : (
                      <button type="button" className="text-btn" onClick={() => setEditing(true)}>Edit</button>
                    )}
                  </div>
                ) : null}
              </div>
              <p className="reorder-hint">Drag to reorder.</p>
              {removedUndo ? (
                removedMarker ? (
                  <p className="removed-undo">Chapter marker removed. <button type="button" className="text-btn" onClick={undoRemove}>Undo</button></p>
                ) : (
                  <p className="removed-undo">Removed. <button type="button" className="text-btn" onClick={undoRemove}>Undo</button></p>
                )
              ) : null}
              {lookup.status === "found" && lookup.titles && lookup.match ? (
                <FoundRows
                  titles={lookup.titles}
                  starts={lookup.match.chapters.map((chapter) => chapter.startSeconds)}
                  total={totalSeconds}
                  wholeFile={lookup.titles.map((_, index) => chapterIsWholeFile(
                    included.map((row) => row.duration),
                    lookup.match?.chapters.map((chapter) => chapter.startSeconds) ?? [],
                    index,
                    totalSeconds,
                  ))}
                  fade={nameFade}
                  disabled={phase === "making"}
                  editing={editing && phase !== "making"}
                  listRef={listRef}
                  onEdit={(index, next) => {
                    pushHistory("rename");
                    setLookup((current) => {
                      const edited = noteEdited(current, index, next);
                      lookupRef.current = edited;
                      return edited;
                    });
                  }}
                  onRemove={removeFoundChapter}
                  onReorder={reorderIncluded}
                />
              ) : (
                <ChapterList
                  rows={rows}
                  fresh={fresh}
                  disabled={phase === "making" || phase === "done"}
                  editing={editing && phase !== "making"}
                  listRef={listRef}
                  onScroll={(top) => {
                    listScroll.current = top;
                  }}
                  scheduleFocus={(target) => {
                    pendingFocus.current = target;
                  }}
                  onEdit={(id, next) => {
                    renamedIds.current.add(id);
                    renamedTitles.current.set(id, next);
                    const session = noteEdited(lookupRef.current, -1, "");
                    lookupRef.current = session;
                    setLookup(session);
                  }}
                  onRemove={removeFileChapter}
                  onChange={(next, moved) => {
                  const changed = next.length !== rows.length || next.some((row, index) => {
                    const prev = rows[index];
                    return !prev || row.id !== prev.id || row.title !== prev.title || row.included !== prev.included;
                  });
                  if (changed) {
                    const move = typeof moved === "string" && /Moved|position|Reorder|Lifted/.test(moved);
                    pushHistory(move ? "move" : "rename");
                  }
                  if (nextPhase(next) === "empty") {
                    setRows(next);
                    setDirty(false);
                    setMissing([]);
                    setPhase("empty");
                    const chosen = coverChosen ? images.find((img) => img.id === coverId) : undefined;
                    if (chosen) {
                      for (const img of images) if (img.url !== chosen.url) URL.revokeObjectURL(img.url);
                      urls.current = urls.current.filter((url) => url === chosen.url);
                      setImages([chosen]);
                      setDropped((prev) => prev.filter((pic) => sameBytes(pic.bytes, chosen.bytes)));
                      setCoverWait(true);
                    } else {
                      revoke();
                      setImages([]);
                      setDropped([]);
                      setCoverId(null);
                      setCoverChosen(false);
                      setCoverWait(false);
                    }
                    if (moved) setLive(moved);
                    return;
                  }
                  setRows(next);
                  setDirty(true);
                  if (moved) setLive(moved);
                }}
              />
              )}
              <div className="lookup-line" role="status">
                {linkOpen ? (
                  <form
                    className="lookup-form"
                    style={linkBox ? { width: linkBox.width, height: linkBox.height } : undefined}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitDifferentLink();
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape") return;
                      event.preventDefault();
                      cancelDifferentLink();
                    }}
                  >
                    <input
                      ref={linkRef}
                      value={linkDraft}
                      placeholder={LINK_PLACEHOLDER}
                      aria-label={LINK_PLACEHOLDER}
                      disabled={phase === "making" || linkBusy}
                      aria-invalid={linkError ? true : undefined}
                      onChange={(event) => {
                        setLinkDraft(event.target.value);
                        if (linkError) setLinkError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        event.preventDefault();
                        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
                        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                        void submitDifferentLink();
                      }}
                    />
                    <span className="lookup-form-actions">
                      <button type="submit" className="icon-btn" aria-label="Use this link" disabled={phase === "making" || linkBusy}>
                        <SmallCheck />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Cancel" disabled={phase === "making"} onClick={cancelDifferentLink}>
                        <XIcon />
                      </button>
                    </span>
                  </form>
                ) : (
                  <div className="lookup-status" ref={lookupStatusRef}>
                    {lookup.status === "looking" ? (
                      <span className="lookup-seg">
                        {lookupHint ? <span className="lookup-spin" aria-hidden="true" /> : null}
                        {lookupHint || "Looking up chapter names…"}
                      </span>
                    ) : lookup.offer && lookup.match ? (
                      <span className="lookup-offer">
                        Chapter names found.{" "}
                        <button type="button" className="link" disabled={phase === "making"} onClick={acceptOfferedNames}>Use them</button>
                        {" "}
                        <span className="lookup-alt">(replaces your edits)</span>
                      </span>
                    ) : lookup.failure && title.trim() && !lookup.edited ? (
                      <LookupMiss failure={lookup.failure} book={lookup.book} author={author} disabled={phase === "making"} onAdd={openDifferentLink} onRetry={retryLookup} />
                    ) : lookupHint && lookup.match ? (
                      <span className="lookup-seg"><span className="lookup-spin" aria-hidden="true" />{lookupHint}</span>
                    ) : lookup.status === "found" && lookup.match?.breaksOnly ? (
                      <NoNamesLine
                        disabled={phase === "making"}
                        onAdd={openDifferentLink}
                        offerBreaks={Boolean(lookup.match.offerBreaks)}
                        onSplit={() => void findChapterBreaks()}
                      />
                    ) : lookup.status === "found" && lookup.match?.countMatched ? (
                      <>
                        <LookupCheck />
                        <span className="lookup-source">
                          <CountMatchText href={sourceCopy?.href ?? null} label={sourceCopy?.label ?? null} />
                        </span>
                        {" "}
                        {showsOnlineNames(lookup.match) ? <button type="button" className="link lookup-alt" disabled={phase === "making"} onClick={openDifferentLink}>(wrong chapter names?)</button> : null}
                      </>
                    ) : sourceCopy ? (
                      <>
                        <LookupCheck />
                        <span className="lookup-seg">
                          Chapter names found on{" "}
                          {sourceCopy.href ? (
                            <a className="link" href={sourceCopy.href} target="_blank" rel="noopener noreferrer" title={sourceCopy.label ?? undefined} aria-label={sourceCopy.label ?? undefined}>{sourceCopy.platform}</a>
                          ) : (
                            sourceCopy.platform
                          )}
                          {lookup.match?.borrowedNames ? <> {ANOTHER_EDITION_SUFFIX}</> : "."}
                        </span>
                        {" "}
                        {showsOnlineNames(lookup.match) ? <button type="button" className="link lookup-alt" disabled={phase === "making"} onClick={openDifferentLink}>(wrong chapter names?)</button> : null}
                      </>
                    ) : lookup.status === "found" && lookup.match?.origin === "files" ? (
                      <NoNamesLine
                        disabled={phase === "making"}
                        onAdd={openDifferentLink}
                        offerBreaks={Boolean(lookup.match.offerBreaks)}
                        onSplit={() => void findChapterBreaks()}
                      />
                    ) : lookup.status === "found" && lookup.match?.origin === "recording" ? (
                      <>
                        <LookupCheck />
                        <span className="lookup-source">{RECORDING_PAUSE_LINE}</span>
                        {" "}
                        <button type="button" className="link" disabled={phase === "making"} onClick={openDifferentLink}>Add a link</button>
                      </>
                    ) : lookup.status === "found" && lookup.match?.origin === "markers" ? (
                      <>
                        <LookupCheck />
                        <span className="lookup-source">{MARKER_CHAPTER_LINE}</span>
                        {" "}
                        <button type="button" className="link" disabled={phase === "making"} onClick={openDifferentLink}>Add a link</button>
                      </>
                    ) : lookup.status === "found" && lookup.match ? (
                      <>
                        <LookupCheck />
                        <span className="lookup-seg">
                          Chapter names found on{" "}
                          {audibleHref ? (
                            <a className="link" href={audibleHref} target="_blank" rel="noopener noreferrer" title={audibleLabel} aria-label={audibleLabel}>Audible</a>
                          ) : (
                            "Audible"
                          )}
                          {lookup.match.borrowedNames ? <> {ANOTHER_EDITION_SUFFIX}</> : "."}
                          {lookup.match.approximate ? <span className="timing-note"> (timing may be approximate)</span> : null}
                        </span>
                        {" "}
                        {showsOnlineNames(lookup.match) ? <button type="button" className="link lookup-alt" disabled={phase === "making"} onClick={openDifferentLink}>(wrong chapter names?)</button> : null}
                        {lookup.match.adjusted && !lookup.match.borrowedNames ? <span className="lookup-alt">(different edition, timing adjusted)</span> : null}
                      </>
                    ) : included.length > 0 && lookupSkipped({ title, author, titles: included.map((row) => row.title), edited: lookup.edited }) ? (
                      <span className="lookup-skipped">
                        <button type="button" className="link" disabled={phase === "making"} onClick={() => void searchOnline()}>Search online for chapter names</button>
                        {lookup.edited ? <>{" "}<span className="lookup-alt">(replaces your edits)</span></> : null}
                        {" "}
                        <button type="button" className="link" disabled={phase === "making"} onClick={openDifferentLink}>Add a link</button>
                      </span>
                    ) : null}
                  </div>
                )}
                {linkOpen && linkError === "Invalid link" ? <p className="lookup-error">{linkError}</p> : null}
                {linkOpen && linkError && linkError !== "Invalid link" ? (
                  <div className="lookup-reject">
                    <LookupX />
                    <span className="lookup-copy">
                      {linkError.startsWith("That link is a different book") ? (
                        <>
                          {linkError}{" "}
                          <button type="button" className="link" onClick={selectLinkDraft}>Add a link</button>
                          {" "}to the right one.
                        </>
                      ) : (
                        <>
                          That edition's chapters didn't line up with your files.{" "}
                          <button type="button" className="link" onClick={selectLinkDraft}>Add a link</button>
                          {" "}to your edition.
                        </>
                      )}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {phase !== "empty" && phase !== "done" && rows.length > 0 ? (
            <div className={phase === "making" ? "details locked" : "details"}>
              <div className="details-grid">
                <div className="cover-col">
                  <CoverBox
                    cover={cover}
                    disabled={phase === "making"}
                    onPick={() => coverRef.current?.click()}
                    onClear={() => {
                      pushHistory("restore");
                      const current = images.find((img) => img.id === coverId);
                      if (current?.source === "audible") audibleSkip.current = current.id;
                      setCoverId(null);
                      setCoverChosen(false);
                      setDirty(true);
                    }}
                    onDropImage={(file) => {
                      void attachImage(file);
                    }}
                  />
                  {rows.length > 0 ? (
                    <p className="lookup-stats">
                      {statsLine.split(" · ").map((part, index) => <span key={index}>{part}</span>)}
                    </p>
                  ) : null}
                </div>
                <div className="fields">
                  <div className="field">
                    <label htmlFor="book-title">Title</label>
                    <input
                      id="book-title"
                      ref={titleRef}
                      value={title}
                      placeholder="Untitled"
                      disabled={phase === "making"}
                      aria-invalid={titleHint || undefined}
                      aria-describedby={titleHint ? "title-hint" : undefined}
                      onChange={(event) => {
                        beginFieldEdit("title");
                        titleSourceRef.current = "user";
                        titleValueRef.current = event.target.value;
                        setTitle(event.target.value);
                        setTitleHint(false);
                        setDirty(true);
                      }}
                    />
                    {titleHint ? (
                      <p className="err" id="title-hint">
                        Add a title
                      </p>
                    ) : null}
                  </div>
                  <div className="field">
                    <label htmlFor="book-author">Author</label>
                    <input
                      id="book-author"
                      value={author}
                      disabled={phase === "making"}
                      onChange={(event) => {
                        beginFieldEdit("author");
                        authorValueRef.current = event.target.value;
                        authorSourceRef.current = "user";
                        setAuthor(event.target.value);
                        setAuthorSource("user");
                        setDirty(true);
                      }}
                      onBlur={() => flushPendingAuthor()}
                    />
                  </div>
                  {narratorOpen ? (
                    <div className="field">
                      <label htmlFor="book-narrator">Narrator (optional)</label>
                      <input
                        id="book-narrator"
                        value={narrator}
                        disabled={phase === "making"}
                        autoFocus={!narrator}
                        onChange={(event) => {
                          beginFieldEdit("narrator");
                          const next = narratorAfterEdit(event.target.value);
                          narratorValueRef.current = next.narrator;
                          narratorSourceRef.current = next.source;
                          narratorOpenRef.current = next.open;
                          setNarrator(next.narrator);
                          setNarratorSource(next.source);
                          setNarratorOpen(next.open);
                          setDirty(true);
                        }}
                        onBlur={() => {
                          if (!narrator.trim()) setNarratorOpen(false);
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="add-narrator"
                      disabled={phase === "making"}
                      onClick={() => {
                        setNarratorOpen(true);
                        setDirty(true);
                      }}
                    >
                      + Add narrator
                    </button>
                  )}
                </div>
              </div>
              {gallery.length > 0 || unreadNote ? (
                <div className="alts">
                  {gallery.length > 0 ? (
                    <>
                      <p className="cap">Cover</p>
                      <div className="thumbs">
                        {gallery.map((img) => (
                          <button
                            key={img.id}
                            type="button"
                            className="thumb"
                            aria-label="Use this cover"
                            disabled={phase === "making"}
                            onClick={() => {
                              if (img.id === coverId) return;
                              pushHistory("restore");
                              setCoverId(img.id);
                              setCoverChosen(true);
                              setDirty(true);
                            }}
                          >
                            <img src={img.url} alt="" />
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}
                  {unreadNote ? <p className="unread" role="status">{unreadNote}</p> : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {fail ? (
            <div className="banner" role="alert">
              <AlertIcon />
              <div>
                <p>{fail}</p>
                {failDetail ? <ErrorDetails text={failDetail} /> : null}
              </div>
            </div>
          ) : null}

          {notes.length > 0 && phase !== "done" ? (
            <div className="notes">
              {notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          ) : null}

          {phase === "making" ? (
            <>
              <div
                className={cancelling ? "bar indeterminate stopped" : "bar indeterminate"}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={showPct ? pct : undefined}
                aria-label="Making the audiobook"
              >
                {showPct ? <div className="fill" style={{ width: `${Math.max(pct, 4)}%` }} /> : null}
                <div className="label">Making the audiobook…</div>
              </div>
              <div className="progress-meta">
                <p className="progress-line1">{cancelling ? "Cancelling…" : `${batchLead}${statusLine ?? lines.line1}`}</p>
                <p className="progress-line2">{lines.line2}</p>
              </div>
              <button ref={cancelRef} type="button" className="cancel" onClick={cancel} disabled={cancelling}>
                Cancel
              </button>
            </>
          ) : null}

          {phase === "done" && result ? (
            <div className="success">
              <CheckIcon />
              <h2>Ready</h2>
              {result.chapterSource === "files" ? (
                <div className="lookup-line encode-fallback">
                  <div className="lookup-status">
                    <NoNamesLine copyClass="lookup-copy" onAdd={openReadyLink} />
                  </div>
                </div>
              ) : null}
              {archiveNote ? <p className="save-note">{archiveNote}</p> : null}
              <button type="button" className="btn" onClick={() => download()}>
                {downloadAsked ? "Download again" : "Download"}
              </button>
              <button type="button" className="quiet" onClick={reset}>
                Start over
              </button>
            </div>
          ) : null}

          {phase === "ready" && included.length > 0 ? (
              <button ref={stitchRef} type="button" className="btn" disabled={included.length === 0 || support === "no"} onClick={() => void make()}>
                {fail ? "Try again" : "Stitch It"}
              </button>
          ) : null}
    </>
  );

  return (
    <div
      className={`${phase !== "empty" && !(phase === "done" && result) ? "bindery has-list" : "bindery"}${note ? " dialog-open" : ""}`}
      inert={note !== null}
    >
      <LibraryScene />
      {dragOver ? <div className="page-outline" /> : null}
      <header className="top">
        <div className="brand">
          <h1 className="wordmark">
            <button type="button" className="home" aria-label="Stitch home" disabled={phase === "making"} onClick={startOver}>Stitch</button>
          </h1>
          <p className="subtitle">Convert MP3s to M4B<span className="subtitle-sep"> | </span>Automatic chapter names<span className="subtitle-sep"> | </span>Files stay on your device</p>
        </div>
        <div className="menu" ref={menuRef}>
          <button
            ref={menuBtnRef}
            type="button"
            className="menu-btn"
            aria-label="Menu"
            aria-expanded={menuOpen}
            aria-controls="app-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="menu-icon" aria-hidden="true" />
          </button>
          {menuOpen ? (
            <div id="app-menu" className="menu-pop">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setNote("how");
                }}
              >
                How it works
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setNote("privacy");
                }}
              >
                Privacy
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setNote("recent");
                }}
              >
                Recent books
              </button>
              {location.protocol !== "file:" ? (
                <a href={`${import.meta.env.BASE_URL}stitch.html`} download="stitch.html">Download HTML</a>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setNote("licenses");
                }}
              >
                Licenses
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="wrap">
        {showMain ? (
        <main ref={mainRef} className="card" aria-busy={phase === "making"}>
          {cardBody}
        </main>
        ) : null}
        {batch.length > 0 ? (
          <BatchQueue
            inPlace={batchInPlace}
            minHeight={batchInPlace ? dropCardHeight : null}
            books={batch}
            openId={batchOpenId}
            openBody={batchOpenId && phase !== "empty" ? <div className="card batch-open" aria-busy={phase === "making"}>{cardBody}</div> : null}
            locked={batchRunning || phase === "making"}
            onToggle={toggleBatchBook}
            running={batchRunning}
            stopping={batchStopping}
            working={batchStep.current?.stage === "making" ? (showPct ? `${pct}%` : "Making…") : lookup.status === "looking" ? "Finding chapter names…" : "Loading…"}
            onStart={startBatch}
            onStop={() => setBatchStopping(true)}
            onAdd={openBatchPicker}
            onClear={clearBatch}
            onRetry={retryBatchBook}
            onRemove={removeBatchBook}
            canUndo={batchUndoCount > 0 && !batchRunning}
            onUndo={undoBatch}
            openLookup={lookup.status}
            alreadyM4b={batchM4b}
            closing={batchClosingId != null && batchClosingId === batchOpenId}
          />
        ) : null}
        {phase === "empty" && clearedUndo ? (
          <div className={clearedFading ? "cleared-undo fading" : "cleared-undo"}>
            <button type="button" className="undo-chip" aria-label="Undo start over" onClick={undoClear}>
              Undo
            </button>
          </div>
        ) : null}
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept=".mp3,audio/mpeg,image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic"
        onChange={(event) => void onPick(event.target.files)}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        hidden
        onChange={(event) => void onPick(event.target.files)}
      />
      <input
        ref={batchFolderRef}
        type="file"
        data-batch=""
        multiple
        hidden
        onChange={(event) => void onBatchPick(event.target.files)}
      />
      <input
        ref={coverRef}
        type="file"
        hidden
        accept="image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void attachImage(file);
        }}
      />
      <div className="sr" aria-live="polite">
        {live}
      </div>
      {note ? createPortal(
        <div className="how-backdrop" onClick={() => closeDialog()}>
          <div
            ref={dialogRef}
            className={note === "recent" ? "how-dialog recent" : note === "licenses" ? "how-dialog licenses" : "how-dialog"}
            role="dialog"
            aria-modal="true"
            aria-labelledby="how-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              ref={howCloseRef}
              type="button"
              className="how-close"
              aria-label="Close"
              onClick={() => closeDialog()}
            >
              <XIcon />
            </button>
            {note === "how" ? (
              <>
                <h2 id="how-title">How it works</h2>
                <ul>
                  <li>Drop your MP3s or a folder.</li>
                  <li>Check chapter order, title, author, and cover.</li>
                  <li>Click <strong>Stitch It</strong>.</li>
                  <li>Download your M4B.</li>
                </ul>
                <h3>Batch</h3>
                <p>Pick a folder with one subfolder per book. Stitch makes each book in turn, in series order.</p>
                <button
                  type="button"
                  className="text-btn how-action"
                  onClick={() => {
                    openBatchPicker();
                    closeDialog();
                  }}
                >
                  {BATCH_PICK_LABEL}
                </button>
              </>
            ) : note === "privacy" ? (
              <>
                <h2 id="how-title">Privacy</h2>
                <ul>
                  <li>Files never leave your device.</li>
                  <li>No accounts, no tracking, no analytics.</li>
                  <li>Recent books are saved only in this browser.</li>
                  <li>Clear them anytime from Recent books.</li>
                  <li>Only the title and author are sent online, to find chapter names and a cover. Your audio never leaves this device.</li>
                </ul>
              </>
            ) : note === "licenses" ? (
              <LicenseDialog components={LICENSE_COMPONENTS} />
            ) : (
              <>
                <h2 id="how-title">Recent books</h2>
                {recentNote ? <p className="recent-empty">{recentNote}</p> : null}
                {recent.length === 0 ? (
                  recentNote ? null : <p className="recent-empty">No finished books yet.</p>
                ) : (
                  <ul className="recent-list">
                    {recent.map((book) => (
                      <li key={book.id} className="recent-row">
                        {undoIds.includes(book.id) ? (
                          <p className="recent-undo">Deleted. <button type="button" className="text-btn" onClick={() => undoDelete(book.id)}>Undo</button></p>
                        ) : (
                          <>
                            <div className="recent-thumb">
                              {book.thumbUrl ? <img src={book.thumbUrl} alt="" /> : null}
                            </div>
                            <div>
                              <p className="recent-title">{book.title}</p>
                              <p className="recent-meta num">{formatBytes(book.size)} · {formatRecentDate(book.savedAt)}</p>
                              <div className="recent-actions">
                                <button
                                  type="button"
                                  className="text-btn"
                                  onClick={() => {
                                    void takeRecentDownload(book).then((result) => {
                                      if (!result.ok) {
                                        setRecentNote(result.notice);
                                        if (book.thumbUrl) URL.revokeObjectURL(book.thumbUrl);
                                        setRecent((prev) => prev.filter((item) => item.id !== book.id));
                                        return;
                                      }
                                      downloadBlob(new Blob([result.bytes as BlobPart], { type: "audio/mp4" }), book.name);
                                    });
                                  }}
                                >
                                  Download
                                </button>
                                <button
                                  type="button"
                                  className="text-btn"
                                  onClick={() => scheduleDelete(book)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {recent.length > 0 ? <p className="recent-total num">{formatBytes(storedBytes(recent))} on this device</p> : null}
              </>
            )}
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

function ErrorDetails({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="link"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void navigator.clipboard?.writeText(text).catch(() => undefined);
        }}
      >
        Details
      </button>
      {open ? <pre>{text}</pre> : null}
    </>
  );
}

function LicenseDialog({ components }: { components: LicenseComponent[] }) {
  return (
    <>
      <h2 id="how-title">Licenses</h2>
      <p className="license-lede">Stitch runs entirely in your browser using these open-source projects.</p>
      {components.map((component) => (
        <article className="license-card" key={component.id} id={`component-${component.id}`}>
          <h3>
            {component.name}
            {component.version ? ` · ${component.version}` : ""}
            {` · ${component.license}`}
            {component.homepage ? (
              <>
                {" "}
                <a href={component.homepage}>source</a>
              </>
            ) : null}
          </h3>
          <details>
            <summary>Details ▸</summary>
            <div className="license-notes">{component.notes}</div>
            {component.licenseText ? <pre className="license-text">{component.licenseText}</pre> : null}
          </details>
        </article>
      ))}
    </>
  );
}

type RowDrag = { from: number; to: number; dy: number; heights: number[]; gap: number };

function beginRowDrag(
  event: ReactPointerEvent<HTMLElement>,
  index: number,
  disabled: boolean,
  listRef: RefObject<HTMLDivElement | null>,
  setDrag: Dispatch<SetStateAction<RowDrag | null>>,
  onDrop: (from: number, to: number) => void,
) {
  if (disabled || event.button !== 0) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("input, textarea, a, .remove, .name, .name-input")) return;
  const row = event.currentTarget;
  event.preventDefault();
  row.querySelector<HTMLElement>(".handle")?.focus({ preventScroll: true });
  try { row.setPointerCapture(event.pointerId); } catch { /* already released */ }
  const pointerId = event.pointerId;
  const startY = event.clientY;
  const startScroll = listRef.current?.scrollTop ?? 0;
  const from = index;
  let to = index;
  let pointerY = event.clientY;
  let alive = true;
  const metrics = () => rowMetrics(listRef.current);
  const place = () => {
    const dy = dragOffset(pointerY - startY, listRef.current?.scrollTop ?? 0, startScroll);
    const measured = metrics();
    to = dragTargetByHeights(from, dy, measured.heights, measured.gap);
    setDrag({ from, to, dy, heights: measured.heights, gap: measured.gap });
  };
  const tick = () => {
    if (!alive) return;
    const box = listRef.current;
    if (box) {
      const rect = box.getBoundingClientRect();
      const step = autoScrollStep(pointerY, rect.top, rect.height);
      if (step !== 0) {
        const max = Math.max(0, box.scrollHeight - box.clientHeight);
        const next = Math.max(0, Math.min(max, box.scrollTop + step));
        if (next !== box.scrollTop) {
          box.scrollTop = next;
          place();
        }
      }
    }
    requestAnimationFrame(tick);
  };
  const movePtr = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    pointerY = ev.clientY;
    place();
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    alive = false;
    row.removeEventListener("pointermove", movePtr);
    row.removeEventListener("pointerup", up);
    row.removeEventListener("pointercancel", up);
    setDrag(null);
    if (to !== from) onDrop(from, to);
  };
  row.addEventListener("pointermove", movePtr);
  row.addEventListener("pointerup", up);
  row.addEventListener("pointercancel", up);
  requestAnimationFrame(tick);
}

function FoundRows({
  titles,
  starts,
  total,
  wholeFile,
  fade,
  disabled,
  editing,
  listRef,
  onEdit,
  onRemove,
  onReorder,
}: {
  titles: readonly string[];
  starts: readonly number[];
  total: number;
  wholeFile: readonly boolean[];
  fade: boolean;
  disabled: boolean;
  editing: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  onEdit: (index: number, title: string) => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
}) {
  const [edit, setEdit] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [drag, setDrag] = useState<RowDrag | null>(null);
  const [lift, setLift] = useState<number | null>(null);
  const origin = useRef<number | null>(null);
  return (
    <div className="rows" ref={listRef}>
      {titles.map((title, index) => {
        const end = starts[index + 1] ?? total;
        const len = Math.max(0, end - (starts[index] ?? 0));
        const marker = !wholeFile[index];
        const shift = drag ? dragShift(index, drag.from, drag.to, drag.heights, drag.gap) : 0;
        const y = drag && index === drag.from ? drag.dy : shift;
        return (
          <div
            className={`row${fade ? " enter" : ""}${lift === index ? " lifted" : ""}${drag?.from === index ? " dragging" : ""}`}
            key={`${titles.length}:${index}`}
            style={{
              transform: y ? `translateY(${y}px)` : undefined,
              transition: drag && index === drag.from ? "none" : "transform 150ms cubic-bezier(.2,.8,.2,1)",
              animationDelay: fade ? `${Math.min(index * 20, 300)}ms` : undefined,
            }}
            onPointerDown={(event) => beginRowDrag(event, index, disabled, listRef, setDrag, onReorder)}
          >
            <button
              type="button"
              className="handle"
              aria-label={`Reorder ${title}`}
              aria-pressed={lift === index}
              disabled={disabled}
              onKeyDown={(event) => {
                if (disabled) return;
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  if (lift === null) {
                    origin.current = index;
                    setLift(index);
                  } else {
                    setLift(null);
                    origin.current = null;
                  }
                } else if (event.key === "Escape" && lift !== null && origin.current !== null) {
                  event.preventDefault();
                  const back = origin.current;
                  setLift(null);
                  origin.current = null;
                  if (back !== index) onReorder(index, back);
                } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && lift !== null) {
                  event.preventDefault();
                  const dir = event.key === "ArrowUp" ? -1 : 1;
                  const next = lift + dir;
                  if (next < 0 || next >= titles.length) return;
                  setLift(next);
                  onReorder(lift, next);
                  requestAnimationFrame(() => {
                    listRef.current?.querySelectorAll<HTMLElement>(".row")[next]
                      ?.querySelector<HTMLButtonElement>(".handle")
                      ?.focus({ preventScroll: true });
                  });
                }
              }}
            >
              <Dots />
            </button>
            <span className="idx">{index + 1}</span>
            <div className="name-stack">
              {edit === index ? (
                <input
                  className="name-input"
                  value={draft}
                  aria-label="Chapter name"
                  autoFocus
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => {
                    const next = draft.trim() || title;
                    if (next !== title) onEdit(index, next);
                    setEdit(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      (event.target as HTMLInputElement).blur();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setEdit(null);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className={fade ? "name xfade" : "name"}
                  disabled={disabled}
                  title={title}
                  onClick={() => {
                    setDraft(title);
                    setEdit(index);
                  }}
                >
                  <span className="name-clip">{title}</span>
                </button>
              )}
            </div>
            <span className="len num">{formatClock(len)}</span>
            {editing ? (
              <button
                type="button"
                className="remove"
                aria-label={marker ? `Remove chapter marker ${index + 1}` : `Remove chapter ${index + 1}`}
                disabled={disabled}
                onClick={() => onRemove(index)}
              >
                <XIcon />
              </button>
            ) : (
              <span className="handle-gap" />
            )}
          </div>
        );
      })}
    </div>
  );
}

function markFileProblems(
  rows: ChapterRow<InspectResult>[],
  included: ChapterRow<InspectResult>[],
  hits: FileHit[],
  warnings: FileHit[],
): ChapterRow<InspectResult>[] {
  const hitAt = new Map<number, string>();
  for (const hit of hits) if (blocks(hit.code)) hitAt.set(hit.fileIndex, hit.code);
  const warnAt = new Set(warnings.filter((hit) => hit.code === "TRUNCATED").map((hit) => hit.fileIndex));
  return rows.map((row) => {
    const index = included.findIndex((item) => item.id === row.id);
    if (index < 0) return row;
    const code = hitAt.get(index);
    if (code) return { ...row, included: false, problem: problemFromCode(code, true) ?? "bad-file", duration: 0 };
    if (warnAt.has(index)) return { ...row, problem: "truncated" };
    return row;
  });
}

function ChapterList({
  rows,
  fresh,
  disabled,
  editing,
  listRef,
  onChange,
  onEdit,
  onRemove,
  onScroll,
  scheduleFocus,
}: {
  rows: ChapterRow<InspectResult>[];
  fresh: boolean;
  disabled: boolean;
  editing: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  onChange: (rows: ChapterRow<InspectResult>[], announce?: string) => void;
  onEdit?: (id: string, title: string) => void;
  onRemove: (index: number) => void;
  onScroll: (top: number) => void;
  scheduleFocus: (target: number | "zone") => void;
}) {
  const [fade, setFade] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [drag, setDrag] = useState<{ from: number; to: number; dy: number; heights: number[]; gap: number } | null>(null);
  const [lift, setLift] = useState<number | null>(null);
  const origin = useRef<ChapterRow<InspectResult>[] | null>(null);
  const scroll = rows.length > 12;

  useEffect(() => {
    const el = listRef.current;
    if (!el || !scroll) {
      setFade(false);
      return;
    }
    const measure = () => {
      const overflow = el.scrollHeight > el.clientHeight + 4;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      onScroll(el.scrollTop);
      setFade(overflow && !atEnd);
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      obs.disconnect();
    };
  }, [rows.length, scroll]);

  useEffect(() => {
    if (!edit) return;
    listRef.current?.querySelector<HTMLInputElement>(".name-input")?.focus({ preventScroll: true });
  }, [edit, listRef]);

  function commitEdit(id: string, value: string, previous: string) {
    const next = value.trim() || previous;
    onChange(rows.map((row) => (row.id === id ? { ...row, title: next } : row)));
    if (next !== previous) onEdit?.(id, next);
    setEdit(null);
  }

  function move(from: number, to: number, announce: boolean) {
    if (from === to || to < 0 || to >= rows.length) return rows;
    const next = rows.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next, announce ? `Moved ${item.title} to position ${to + 1}.` : undefined);
    return next;
  }

  return (
    <div className={`rows${scroll ? " scroll" : ""}${fade ? " fade" : ""}`} ref={listRef}>
      {rows.map((row, index) => {
        const excluded = !row.included;
        const cut = row.problem === "truncated";
        const label = excluded ? row.name : row.title;
        const shift = drag ? dragShift(index, drag.from, drag.to, drag.heights, drag.gap) : 0;
        const y = drag && index === drag.from ? drag.dy : shift;
        const note = row.included && row.problem ? rowProblemText(row.problem) : null;
        return (
          <div
            key={row.id}
            className={`row${excluded ? " bad" : ""}${cut ? " cut" : ""}${fresh ? " enter" : ""}${lift === index ? " lifted" : ""}${drag?.from === index ? " dragging" : ""}`}
            style={{
              transform: y ? `translateY(${y}px)` : undefined,
              transition: drag && index === drag.from ? "none" : "transform 150ms cubic-bezier(.2,.8,.2,1)",
              animationDelay: fresh ? `${Math.min(index * 20, 300)}ms` : undefined,
            }}
            onPointerDown={(event) => beginRowDrag(event, index, disabled, listRef, setDrag, (from, to) => { move(from, to, true); })}
          >
            {excluded ? (
              <span className="handle" aria-hidden="true"><Dots /></span>
            ) : (
            <button
              type="button"
              className="handle"
              aria-label={`Reorder ${label}`}
              aria-pressed={lift === index}
              disabled={disabled}
              onKeyDown={(event) => {
                if (disabled) return;
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  if (lift === null) {
                    origin.current = rows;
                    setLift(index);
                    onChange(rows, `Lifted ${label}. Use the arrow keys to move it.`);
                  } else {
                    setLift(null);
                    origin.current = null;
                    onChange(rows, `Moved ${label} to position ${index + 1}.`);
                  }
                } else if (event.key === "Escape" && lift !== null && origin.current) {
                  event.preventDefault();
                  setLift(null);
                  onChange(origin.current, "Reorder cancelled.");
                  origin.current = null;
                } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && lift !== null) {
                  event.preventDefault();
                  const dir = event.key === "ArrowUp" ? -1 : 1;
                  const next = lift + dir;
                  if (next < 0 || next >= rows.length) return;
                  const copy = rows.slice();
                  const [item] = copy.splice(lift, 1);
                  copy.splice(next, 0, item);
                  setLift(next);
                  onChange(copy, `${item.included ? item.title : item.name}, position ${next + 1}.`);
                  requestAnimationFrame(() => {
                    const rowEls = listRef.current?.querySelectorAll<HTMLElement>(".row");
                    rowEls?.[next]?.querySelector<HTMLButtonElement>(".handle")?.focus({ preventScroll: true });
                  });
                }
              }}
            >
              <Dots />
            </button>
            )}
            <span className="idx">{chapterIndex(rows, index)}</span>
            {excluded ? (
              <span className="name" title={row.name}>
                {row.name}
              </span>
            ) : (
              <div className="name-stack">
                {edit === row.id ? (
                  <input
                    className="name-input"
                    value={draft}
                    aria-label="Chapter name"
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => commitEdit(row.id, draft, row.title)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitEdit(row.id, draft, row.title);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        setEdit(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="name"
                    disabled={disabled}
                    title={row.title}
                    onClick={() => {
                      setEdit(row.id);
                      setDraft(row.title);
                    }}
                  >
                    <span className="name-clip">{row.title}</span>
                  </button>
                )}
              </div>
            )}
            <span className="len">
              {excluded ? (
                rowProblemText(row.problem ?? "bad-file")
              ) : (
                <>
                  {cut ? <AlertIcon /> : null}
                  {formatClock(row.duration)}
                </>
              )}
            </span>
            {editing ? (
              <button
                type="button"
                className="remove"
                aria-label={`Remove chapter ${chapterIndex(rows, index) || String(index + 1)}`}
                disabled={disabled}
                onClick={() => {
                  const includedLeft = rows.some((item, i) => i !== index && item.included);
                  scheduleFocus(includedLeft ? Math.min(index, rows.length - 2) : "zone");
                  onRemove(index);
                }}
              >
                <XIcon />
              </button>
            ) : (
              <span className="handle-gap" />
            )}
            {note ? <p className="cut-line" title={note}><span>{note}</span></p> : null}
            {excluded ? <p className="bad-line" title={rowProblemText(row.problem ?? "bad-file")}><span>{rowProblemText(row.problem ?? "bad-file")}</span></p> : null}
          </div>
        );
      })}
    </div>
  );
}

function rowMetrics(list: HTMLElement | null): { heights: number[]; gap: number } {
  if (!list) return { heights: [], gap: 9 };
  const els = [...list.querySelectorAll<HTMLElement>(":scope > .row")];
  const heights = els.map((el) => el.getBoundingClientRect().height);
  const raw = getComputedStyle(list).rowGap || getComputedStyle(list).gap;
  const gap = parseFloat(raw);
  return { heights, gap: Number.isFinite(gap) ? gap : 9 };
}

function chapterIndex(rows: ChapterRow[], index: number): string {
  if (!rows[index]?.included) return "";
  let n = 0;
  for (let i = 0; i <= index; i++) if (rows[i]?.included) n += 1;
  return String(n);
}

function CoverBox({
  cover,
  disabled,
  onPick,
  onClear,
  onDropImage,
}: {
  cover: UiImage | null;
  disabled?: boolean;
  onPick: () => void;
  onClear: () => void;
  onDropImage: (file: File) => void;
}) {
  return (
    <div
      className="cover-wrap"
      data-cover
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        const file = event.dataTransfer.files?.[0];
        if (file && (IMAGE_NAME.test(file.name) || /^image\/(jpeg|png|webp|heic|heif)/i.test(file.type))) onDropImage(file);
      }}
    >
      <button type="button" className={cover ? "cover" : "cover empty"} aria-label={cover ? "Change cover" : "Add cover"} disabled={disabled} onClick={onPick}>
        {cover ? <img src={cover.url} alt="" /> : "Add cover"}
      </button>
      {cover ? (
        <>
          <span className="scrim">
            <span className="change">Change</span>
          </span>
          <button
            type="button"
            className="touch-x"
            aria-label="Remove cover"
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation();
              onClear();
            }}
          >
            ×
          </button>
        </>
      ) : null}
    </div>
  );
}

function SmallCheck() {
  return (
    <svg className="icon-check" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M2.5 7.2 5.6 10.2 11.5 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function unreadLine(count: number): string {
  return count === 1 ? "1 image couldn't be read." : `${count} images couldn't be read.`;
}

function NoNamesLine({
  disabled = false,
  onAdd,
  offerBreaks = false,
  onSplit,
  copyClass = "lookup-source",
}: {
  disabled?: boolean;
  onAdd: () => void;
  offerBreaks?: boolean;
  onSplit?: () => void;
  copyClass?: string;
}) {
  return (
    <>
      <LookupX />
      <span className={copyClass}>
        {NO_CHAPTER_NAMES_LINE}{" "}
        <button type="button" className="link" disabled={disabled} onClick={onAdd}>Add a link</button>
        {offerBreaks && onSplit ? (
          <>
            {" "}
            <button type="button" className="link" disabled={disabled} onClick={onSplit}>Split at silences</button>
          </>
        ) : null}
      </span>
    </>
  );
}

function BatchQueue({ inPlace, minHeight, books, openId, openBody, locked, onToggle, running, stopping, working, onStart, onStop, onAdd, onClear, onRetry, onRemove, canUndo, onUndo, openLookup, closing, alreadyM4b }: {
  inPlace: boolean;
  minHeight: number | null;
  books: BatchBook[];
  openId: string | null;
  openBody: React.ReactNode;
  locked: boolean;
  onToggle: (id: string) => void;
  running: boolean;
  stopping: boolean;
  working: string;
  onStart: () => void;
  onStop: () => void;
  onAdd: () => void;
  onClear: () => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
  canUndo: boolean;
  onUndo: () => void;
  openLookup: LookupStatus;
  closing: boolean;
  alreadyM4b: string[];
}) {
  const waiting = books.some((book) => book.status === "queued");
  const state = (book: BatchBook) =>
    book.status === "working" ? working
      : book.status === "done" ? (book.downloaded ? "Downloaded" : "Ready")
        : book.status === "failed" ? "Failed"
          : batchSearchState(book, book.id === openId ? openLookup : null);
  return (
    <section className={inPlace ? "batch card in-place" : "batch card"} aria-label="Batch" style={minHeight ? { minHeight } : undefined}>
      <div className="batch-head">
        <h2>Batch</h2>
        <span className="batch-sum">{batchSummary(books)}</span>
        {canUndo ? <button type="button" className="text-btn batch-undo" onClick={onUndo}>Undo</button> : null}
      </div>
      <ol className={openId ? "batch-list has-open" : "batch-list"}>
        {books.map((book, index) => {
          const people = [book.author, book.narrator ? `narrated by ${book.narrator}` : ""].filter(Boolean).join(" · ");
          const sub = book.status === "failed" && book.error ? book.error : people || book.label;
          const name = book.title || book.label;
          return (
            <li key={book.id} className={`batch-item ${book.status}${book.id === openId ? " open" : ""}`}>
              <div className="batch-row">
              <span className="batch-num">{index + 1}</span>
              <button
                type="button"
                className="batch-text batch-toggle"
                aria-expanded={book.id === openId}
                disabled={locked && book.id !== openId}
                onClick={() => onToggle(book.id)}
              >
                <span className="batch-title" title={name}>{name}</span>
                <span className="batch-meta" title={sub}>{sub}</span>
              </button>
              <span className="batch-state">{state(book)}</span>
              <span className="batch-tools">
                {book.status === "failed" ? (
                  <button type="button" className="link" onClick={() => onRetry(book.id)}>Retry</button>
                ) : null}
                <button type="button" className="batch-icon" aria-label={`Remove ${name}`} disabled={book.status === "working" || (locked && book.id === openId)} onClick={() => onRemove(book.id)}>×</button>
              </span>
              </div>
              {book.id === openId && openBody ? <BatchBody closing={closing}>{openBody}</BatchBody> : null}
            </li>
          );
        })}
      </ol>
      <AlreadyM4b names={alreadyM4b} />
      <div className="batch-actions">
        {running ? (
          <button type="button" className="btn" disabled={stopping} onClick={onStop}>
            {stopping ? "Stopping after this book…" : "Stop after this book"}
          </button>
        ) : (
          <button type="button" className="btn" disabled={!waiting} onClick={onStart}>Start batch</button>
        )}
        <button type="button" className="quiet" onClick={onAdd}>Add folder</button>
        {!running ? <button type="button" className="quiet" onClick={onClear}>Clear batch</button> : null}
      </div>
    </section>
  );
}

/** Quiet note naming M4Bs left out because they're already made. Short lists inline; longer ones fold. */
function AlreadyM4b({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  const list = (
    <ul>
      {names.map((name) => <li key={name} title={name}>{name}</li>)}
    </ul>
  );
  if (names.length <= 3) {
    return (
      <div className="batch-m4b">
        <span className="batch-m4b-head">{ALREADY_M4B_LABEL}</span>
        {list}
      </div>
    );
  }
  return (
    <details className="batch-m4b">
      <summary><span className="batch-m4b-head">{ALREADY_M4B_LABEL}</span> · {names.length}</summary>
      {list}
    </details>
  );
}

/** An open batch book's settings, sliding open and closed. */
function BatchBody({ closing, children }: { closing: boolean; children: React.ReactNode }) {
  const [opening, setOpening] = useState(true);
  const cls = closing ? "batch-body closing" : opening ? "batch-body opening" : "batch-body";
  return (
    <div className={cls} onAnimationEnd={(event) => { if (event.target === event.currentTarget) setOpening(false); }}>
      <div className="batch-body-inner">{children}</div>
    </div>
  );
}

function LookupMiss({ disabled, failure, book, author = "", onAdd, onRetry }: { disabled: boolean; failure: LookupFailure; book?: LookupSession["book"]; author?: string; onAdd: () => void; onRetry: () => void }) {
  if (failure === "offline") {
    return (
      <>
        <LookupX />
        <span className="lookup-copy">
          Couldn't reach the chapter name sources.{" "}
          <button type="button" className="link" disabled={disabled} onClick={onAdd}>Add a link</button>
          {" "}or{" "}
          <button type="button" className="link" disabled={disabled} onClick={onRetry}>try again</button>.
        </span>
      </>
    );
  }
  if (failure === "misaligned" && book?.asin) {
    const href = audibleListingUrl(book.asin, book.region, { title: book.title, author });
    return (
      <>
        <LookupX />
        <span className="lookup-copy">
          Found{" "}
          {href ? (
            <a className="link" href={href} target="_blank" rel="noopener noreferrer" title={`${book.title} (opens Audible)`}>the book</a>
          ) : (
            "the book"
          )}
          , but its chapters didn't line up with your files.{" "}
          <button type="button" className="link" disabled={disabled} onClick={onAdd}>Add a link</button>
          {" "}to your edition.
        </span>
      </>
    );
  }
  if (failure === "misaligned" || failure === "no-chapters") {
    const message = failure === "misaligned"
      ? "Found the book, but its chapters didn't line up with your files."
      : "No chapter list was found for this book.";
    const tail = failure === "misaligned" ? "to your edition." : "to a different edition.";
    return (
      <>
        <LookupX />
        <span className="lookup-copy">
          {message}{" "}
          <button type="button" className="link" disabled={disabled} onClick={onAdd}>Add a link</button>
          {" "}{tail}
        </span>
      </>
    );
  }
  return <NoNamesLine disabled={disabled} copyClass="lookup-copy" onAdd={onAdd} />;
}

function CountMatchText({ href, label }: { href: string | null; label: string | null }) {
  const line = COUNT_MATCH_LINE;
  const at = line.indexOf("online");
  const before = at >= 0 ? line.slice(0, at) : line;
  const after = at >= 0 ? line.slice(at + "online".length) : "";
  const word = at >= 0 ? line.slice(at, at + "online".length) : "";
  return (
    <>
      {before}
      {word && href ? (
        <a className="link" href={href} target="_blank" rel="noopener noreferrer" title={label ?? undefined} aria-label={label ?? undefined}>{word}</a>
      ) : word}
      {after}
    </>
  );
}

function LookupCheck() {
  return (
    <svg className="lookup-mark check" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M2.5 7.2 5.6 10.2 11.5 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function LookupX() {
  return (
    <svg className="lookup-mark miss" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3.2 3.2 10.8 10.8M10.8 3.2 3.2 10.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg className="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 19.5V5a2 2 0 0 1 2-2h9l5 5v11.5a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 19.5z" />
      <path d="M15 3v5h5" />
      <path d="M12 17v-6" />
      <path d="m9 13.5 3-3 3 3" />
    </svg>
  );
}

function Dots() {
  return (
    <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
      {[2, 8, 14].map((y) =>
        [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.15" fill="currentColor" />),
      )}
    </svg>
  );
}

function XIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M3 3l8 8M11 3L3 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg className="mark" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 6v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="10" cy="14" r="0.9" fill="currentColor" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="check" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <circle cx="24" cy="24" r="18" stroke="currentColor" strokeWidth="2" />
      <path d="M15 25.5 21 31.5 33 17.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
