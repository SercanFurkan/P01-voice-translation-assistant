import type { LanguageCode, ServerMessageV3, SessionConsentInput } from '@p01/shared';

/** Options chosen in the side panel before starting. */
export interface CaptureOptions {
  mic: boolean;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  notesLanguages?: LanguageCode[];
  /** The user confirmed that participants were informed (§16). Capture never starts without it. */
  consent?: SessionConsentInput;
}

/* ---- side panel → service worker (chrome.runtime.sendMessage) ---- */

export type PanelRequest =
  | { type: 'capture.start'; tabId: number; options: CaptureOptions }
  | { type: 'capture.stop' }
  | { type: 'pair.start' }
  | { type: 'auth.status' }
  | { type: 'auth.logout' }
  | { type: 'start.outcome' };

export type StartFailure = 'CONSENT_MISSING' | 'NOT_MEETING_TAB' | 'ALREADY_RUNNING' | 'TAB_CAPTURE_FAILED' | 'NO_TOKEN';

/** Short Turkish texts for the user; no technical wording. */
export function friendlyStartError(error: StartFailure, raw = ''): string {
  switch (error) {
    case 'TAB_CAPTURE_FAILED':
      return /not been invoked|activeTab|invoked/i.test(raw)
        ? 'Bu sekmede Minuvo simgesine (veya Alt+M) bir kez tıklayın — sayfa yenilenince Chrome izni sıfırlar.'
        : 'Sekmenin sesi alınamadı. Sayfayı yenileyip Minuvo simgesine (veya Alt+M) tekrar tıklayın.';
    case 'NO_TOKEN':
      return "Minuvo'ya giriş yapın, sonra simgeye tekrar tıklayın.";
    case 'CONSENT_MISSING':
      return 'Başlamadan önce katılımcıları bilgilendirdiğinizi onaylayın.';
    case 'NOT_MEETING_TAB':
      return 'Bir Google Meet, Teams veya Zoom toplantı sekmesi açın.';
    case 'ALREADY_RUNNING':
      return 'Minuvo zaten bir toplantıyı dinliyor.';
  }
}

export type StartResult = { ok: true } | { ok: false; error: StartFailure; message: string };

export interface PairingView {
  code: string;
  link: string;
  expiresAt: string;
}

/** What the last toolbar click / shortcut did, for the panel (it opens after the click). */
export type ClickOutcome =
  | { kind: 'started' }
  | { kind: 'panel_only' }
  | { kind: 'consent_needed' }
  | { kind: 'login_needed' }
  | { kind: 'error'; error: StartFailure; message: string };

export interface AuthStatus {
  hasToken: boolean;
  /** The login tab is open and the service worker is waiting for the token (up to 2 minutes). */
  loginPending?: boolean;
  pairing: PairingView | null;
}

/* ---- service worker → offscreen document ---- */

export type OffscreenCommand =
  | { target: 'offscreen'; type: 'offscreen.start'; streamId: string; token: string; options: CaptureOptions }
  | { target: 'offscreen'; type: 'offscreen.stop' };

/* ---- offscreen document → side panel (port "panel") ---- */

export type CapturePhase = 'idle' | 'starting' | 'live' | 'reconnecting' | 'ending' | 'ended' | 'failed';

/** What the panel folds into its state: server messages plus local capture events. */
export type PanelEvent =
  | { kind: 'server'; msg: ServerMessageV3 }
  | { kind: 'phase'; phase: CapturePhase }
  | { kind: 'warning'; code: 'MIC_DENIED' | 'AUDIO_DROPPED'; text: string }
  | { kind: 'failure'; code: string; text: string };

export type PanelPortMessage = { type: 'replay'; events: PanelEvent[] } | { type: 'event'; event: PanelEvent };

export const PANEL_PORT = 'panel';
export const OFFSCREEN_PATH = 'offscreen.html';
