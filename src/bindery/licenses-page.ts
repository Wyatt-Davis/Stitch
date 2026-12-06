export interface LicenseComponent {
  id: number;
  /** Exact name and version from the COMPONENTS list, before the license dash. */
  title: string;
  name: string;
  version: string;
  license: string;
  homepage: string;
  /** Source-offer and other notes. These stay visible, not inside <details>. */
  notes: string;
  licenseText: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&" + "amp;")
    .replace(/</g, "&" + "lt;")
    .replace(/>/g, "&" + "gt;")
    .replace(/"/g, "&" + "quot;");
}

function splitNameVersion(title: string): { name: string; version: string } {
  const versions = [...title.matchAll(/\d+\.\d+(?:\.\d+)?/g)].map((match) => match[0]);
  let name = title;
  for (const version of versions) name = name.replace(version, "");
  name = name
    .replace(/\(\s*\)/g, "")
    .replace(/\s+,/g, ",")
    .replace(/,\s*,/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/,\s*$/, "");
  return { name, version: versions.join(", ") };
}

export function parseLicenses(source: string): LicenseComponent[] {
  const marker = source.search(/^={10,}\s*$/m);
  const head = marker === -1 ? source : source.slice(0, marker);
  const rest = marker === -1 ? "" : source.slice(marker);
  const sections = new Map<string, string>();
  for (const part of rest.split(/^={10,}\s*$/m)) {
    const trimmed = part.trim();
    const letter = trimmed.match(/^([A-Z])\./);
    if (letter) sections.set(letter[1], trimmed);
  }

  const pieces = head.split(/^-+$/m).map((piece) => piece.trim()).filter(Boolean);
  const list = pieces[0] ?? "";
  const entries = [...list.matchAll(/^\s*(\d+)\.\s+(.+?)\s+-\s+(.+)$/gm)];
  const bodies = new Map<number, string>();
  for (let i = 1; i < pieces.length; i += 2) {
    const id = pieces[i]?.match(/^(\d+)\./);
    if (!id) continue;
    bodies.set(Number(id[1]), pieces[i + 1] ?? "");
  }

  return entries.map((entry) => {
    const id = Number(entry[1]);
    const title = entry[2].trim();
    const license = entry[3].trim();
    const notes = (bodies.get(id) ?? "").trim();
    const { name, version } = splitNameVersion(title);
    const homepage = notes.match(/https?:\/\/\S+/)?.[0]?.replace(/[),.;]+$/, "") ?? "";
    const letters = [...new Set([...notes.matchAll(/section ([A-Z])\b/g)].map((match) => match[1]))];
    const licenseText = letters.map((letter) => sections.get(letter) ?? "").filter(Boolean).join("\n\n");
    return { id, title, name, version, license, homepage, notes, licenseText };
  });
}

export function renderLicensesHtml(components: LicenseComponent[]): string {
  const cards = components.map((component) => {
    const link = component.homepage
      ? `<p class="project"><a href="${escapeHtml(component.homepage)}">${escapeHtml(component.homepage)}</a></p>`
      : "";
    return `    <article class="card" id="component-${component.id}">
      <h2>${escapeHtml(component.title)}</h2>
      <div class="meta">
        <p class="version">${escapeHtml(component.version)}</p>
        <span class="pill">${escapeHtml(component.license)}</span>
      </div>
      ${link}
      <div class="notes">${escapeHtml(component.notes)}</div>
      <details>
        <summary>Show license text</summary>
        <pre class="license">${escapeHtml(component.licenseText)}</pre>
      </details>
    </article>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Licenses — Stitch</title>
    <meta name="theme-color" content="#0B2422" />
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <link rel="icon" type="image/png" sizes="32x32" href="./favicon-32.png" />
    <link rel="icon" type="image/x-icon" href="./favicon.ico" sizes="32x32" />
    <link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />
    <link rel="stylesheet" href="./src/licenses.css" />
  </head>
  <body>
    <main class="page">
      <a class="wordmark" href="index.html">Stitch</a>
      <h1>Licenses</h1>
      <p class="lede">Stitch runs entirely in your browser using these open-source projects.</p>
${cards}
      <p class="plain"><a href="licenses.txt">Plain text version</a></p>
    </main>
  </body>
</html>
`;
}
