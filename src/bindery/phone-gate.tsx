import { useEffect, useRef, useState } from "react";
import { LibraryScene } from "./library";
import { COPIED_MS, STITCH_URL } from "./phone";

async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    /* fall through to the older copy path */
  }
  const area = document.createElement("textarea");
  area.value = url;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

/** Shown instead of the app on a phone. Does not load the engine. */
export function PhoneGate() {
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const timer = useRef<number | null>(null);
  const linkRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const node = linkRef.current;
    if (!showLink || !node) return;
    const selection = window.getSelection();
    if (!selection) return;
    try {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      /* selection is optional */
    }
  }, [showLink]);

  function copy() {
    void copyLink(STITCH_URL).then((ok) => {
      if (!ok) {
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
        setCopied(false);
        setShowLink(true);
        return;
      }
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    });
  }

  return (
    <div className="phone-gate">
      <LibraryScene />
      <div className="phone-gate-card">
        <div className="brand">
          <h1 className="wordmark">Stitch</h1>
        </div>
        <h2>Stitch works on a computer</h2>
        <p>Open this page on a Mac or PC to make your audiobook.</p>
        <button type="button" className="btn" onClick={copy}>
          {copied ? "Copied" : "Copy link"}
        </button>
        {showLink ? <p className="copy-url" ref={linkRef}>{STITCH_URL}</p> : null}
      </div>
    </div>
  );
}