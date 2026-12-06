export const STITCH_URL = "https://stitch-m4b.grok.me";
export const COPIED_MS = 2000;

/** iPhone, iPod, Android phones, Windows Phone. iPad is not a phone. */
const PHONE_UA = /iPhone|iPod|Android.+Mobile|Windows Phone/;

export interface PhoneSignals {
  userAgent: string;
  /** `navigator.userAgentData.mobile`, when the browser exposes it. */
  mobile?: boolean;
  coarse: boolean;
  hoverNone: boolean;
  /** `screen.width`, not the window width. */
  screenWidth: number;
}

/**
 * Phone gate. Decided once at load.
 * A narrow desktop window is not a phone: width alone never blocks.
 * iPad is allowed even when the UA contains "Mobile" or client hints say mobile.
 */
export function detectPhone(signals: PhoneSignals): boolean {
  const ua = signals.userAgent ?? "";
  if (/\biPad\b/.test(ua)) return false;
  if (signals.mobile === true) return true;
  if (PHONE_UA.test(ua)) return true;
  if (signals.coarse && signals.hoverNone && signals.screenWidth < 768) return true;
  return false;
}

export function readPhoneSignals(nav: Navigator = navigator): PhoneSignals {
  const hints = (nav as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  return {
    userAgent: nav.userAgent ?? "",
    mobile: hints?.mobile,
    coarse: window.matchMedia?.("(pointer: coarse)")?.matches ?? false,
    hoverNone: window.matchMedia?.("(hover: none)")?.matches ?? false,
    screenWidth: window.screen?.width ?? 1024,
  };
}
