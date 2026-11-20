/**
 * Browser capability detection for the setup screen (docs/ARCHITECTURE.md §4.3).
 * Tab audio only works in desktop Chromium; everything else is mic-only. The runtime check in
 * capture.ts (audio track count) remains the source of truth, this only decides what to offer.
 */

export interface BrowserSupport {
  /** Chrome, Edge, Brave, Opera... (desktop or mobile). */
  chromium: boolean;
  /** getUserMedia is available (needs a secure context). */
  canCaptureMic: boolean;
  /** getDisplayMedia is available on a Chromium desktop browser. */
  canCaptureTab: boolean;
  secureContext: boolean;
}

interface NavigatorLike {
  userAgent?: string;
  userAgentData?: { brands?: { brand: string }[]; mobile?: boolean };
  mediaDevices?: { getUserMedia?: unknown; getDisplayMedia?: unknown };
}

const CHROMIUM_BRANDS = /Chromium|Google Chrome|Microsoft Edge|Brave|Opera/i;

export function detectBrowser(
  nav: NavigatorLike = typeof navigator === 'undefined' ? {} : (navigator as unknown as NavigatorLike),
  secureContext: boolean = typeof isSecureContext === 'undefined' ? true : isSecureContext,
): BrowserSupport {
  const ua = nav.userAgent ?? '';
  const brands = nav.userAgentData?.brands;
  let chromium: boolean;
  if (brands && brands.length > 0) {
    chromium = brands.some((b) => CHROMIUM_BRANDS.test(b.brand));
  } else {
    // iOS "Chrome" (CriOS) and Firefox for iOS (FxiOS) are WebKit underneath.
    chromium = /(Chrome|Chromium|Edg|OPR)\//.test(ua) && !/CriOS|FxiOS/.test(ua);
  }
  const mobile = nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(ua);
  const md = nav.mediaDevices;
  const canCaptureMic = typeof md?.getUserMedia === 'function';
  const canCaptureTab = chromium && !mobile && typeof md?.getDisplayMedia === 'function';
  return { chromium, canCaptureMic, canCaptureTab, secureContext };
}
