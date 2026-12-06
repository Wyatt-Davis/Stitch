/** A file the chapter plan already measured, plus any embedded marker tags. */
export interface EmbeddedFile {
  tags?: {
    mediaMarkers?: string;
    chapters?: readonly { title: string; startMs: number }[];
  } | null;
  duration: number;
}

export interface EmbeddedChapter {
  title: string;
  startSeconds: number;
}

export interface EmbeddedChapters {
  source: "mediamarkers" | "id3chap";
  chapters: EmbeddedChapter[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0",
  aacute: "á", acirc: "â", aelig: "æ", agrave: "à", aring: "å", atilde: "ã", auml: "ä",
  ccedil: "ç", eacute: "é", ecirc: "ê", egrave: "è", eth: "ð", euml: "ë",
  iacute: "í", icirc: "î", igrave: "ì", iuml: "ï", ntilde: "ñ",
  oacute: "ó", ocirc: "ô", ograve: "ò", oslash: "ø", otilde: "õ", ouml: "ö",
  szlig: "ß", thorn: "þ", uacute: "ú", ucirc: "û", ugrave: "ù", uuml: "ü",
  yacute: "ý", yuml: "ÿ",
};

const CONTINUATION = [
  /\s*\(continued\)\s*$/i,
  /\s*\(cont\.\)\s*$/i,
  /\s*\(cont['’]d\)\s*$/i,
  /\s*-\s*continued\s*$/i,
  /\s+continued\s*$/i,
  /\s*\(\d{1,2}:\d{2}(?::\d{2})?\)\s*$/,
];

const UNICODE_SPACE = /[\s\u00a0\u200b]+/g;

function collapseSpace(value: string): string {
  return value.replace(UNICODE_SPACE, " ").trim();
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (all, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return all;
      try {
        return String.fromCodePoint(code);
      } catch {
        return all;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? all;
  });
}

function cleanName(raw: string): string {
  let name = collapseSpace(decodeEntities(raw));
  if (name.length >= 2) {
    const wrap = (name.startsWith("\"") && name.endsWith("\"")) || (name.startsWith("*") && name.endsWith("*"));
    if (wrap) name = collapseSpace(name.slice(1, -1));
  }
  return name;
}

/** Strip one continuation suffix at a time, but never down to an empty name. */
export function stripContinuation(name: string): string {
  let current = collapseSpace(name);
  for (;;) {
    let next = current;
    for (const pattern of CONTINUATION) {
      const stripped = collapseSpace(current.replace(pattern, ""));
      if (stripped !== current && stripped.length > 0) {
        next = stripped;
        break;
      }
    }
    if (next === current) return current;
    current = next;
  }
}

function parseMarkerTime(raw: string): number | null {
  const match = /^(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  if (![hours, minutes, seconds, fraction].every(Number.isFinite)) return null;
  return hours * 3600 + minutes * 60 + seconds + fraction;
}

function mediaMarkers(xml: string): { name: string; t: number }[] {
  const found: { name: string; t: number }[] = [];
  const blocks = xml.matchAll(/<marker\b[^>]*>([\s\S]*?)<\/marker>/gi);
  for (const block of blocks) {
    const body = block[1] ?? "";
    const name = /<name\b[^>]*>([\s\S]*?)<\/name>/i.exec(body)?.[1] ?? "";
    const time = /<time\b[^>]*>([\s\S]*?)<\/time>/i.exec(body)?.[1];
    if (time == null) continue;
    const t = parseMarkerTime(time);
    if (t == null) continue;
    found.push({ name: cleanName(name), t });
  }
  found.sort((a, b) => a.t - b.t);
  return found;
}

function fileMarkers(file: EmbeddedFile, source: "mediamarkers" | "id3chap"): { name: string; t: number }[] {
  if (source === "mediamarkers") return mediaMarkers(file.tags?.mediaMarkers ?? "");
  const chapters = file.tags?.chapters ?? [];
  return chapters
    .map((chapter) => ({ name: cleanName(chapter.title), t: chapter.startMs / 1000 }))
    .sort((a, b) => a.t - b.t);
}

/**
 * Chapter list carried inside the files. MediaMarkers wins over ID3 CHAP.
 * Returns null when the files have no usable list of at least two chapters.
 */
export function embeddedChapters(files: readonly EmbeddedFile[]): EmbeddedChapters | null {
  const source = files.some((file) => file.tags?.mediaMarkers)
    ? "mediamarkers"
    : files.some((file) => (file.tags?.chapters?.length ?? 0) > 0)
      ? "id3chap"
      : null;
  if (!source) return null;
  const chapters: EmbeddedChapter[] = [];
  let offset = 0;
  let previousKey = "";
  for (const file of files) {
    const duration = file.duration;
    if (duration > 0) {
      for (const marker of fileMarkers(file, source)) {
        if (marker.t < 0 || marker.t >= duration - 0.5) continue;
        const stripped = stripContinuation(marker.name);
        const key = stripped.toLowerCase();
        const start = offset + marker.t;
        if (chapters.length > 0 && key.length > 0 && key === previousKey) continue;
        if (chapters.length > 0 && start < chapters[chapters.length - 1].startSeconds + 1) continue;
        const title = stripped || `Chapter ${chapters.length + 1}`;
        chapters.push({ title, startSeconds: start });
        previousKey = key;
      }
      offset += duration;
    }
  }
  if (chapters.length < 2) return null;
  chapters[0] = { ...chapters[0], startSeconds: 0 };
  return { source, chapters };
}
