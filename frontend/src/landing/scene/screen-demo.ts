/**
 * The meeting demo shown on the laptop screen: four participants, a caption bar (original plus
 * translation) and a "Minuvo notes" panel that fills as the loop plays.
 * Pure timing logic plus a canvas painter; the painter only needs to run when `demoKey` changes.
 */
export interface Participant {
  name: string;
  /** Spoken language tag shown next to the name. */
  lang: string;
  rtl: boolean;
  /** Avatar tint (palette family: amber, jade, sand). */
  tint: string;
  ink: string;
}

/** Tile order: row by row. */
export const PARTICIPANTS: readonly Participant[] = [
  { name: 'Selin', lang: 'TR', rtl: false, tint: '#f1b97f', ink: '#6b3a0c' },
  { name: 'Lukas', lang: 'DE', rtl: false, tint: '#9bdccd', ink: '#0d5246' },
  { name: 'Amira', lang: 'AR', rtl: true, tint: '#f4d8c4', ink: '#7a4616' },
  { name: 'You', lang: 'EN', rtl: false, tint: '#cfe9e2', ink: '#0d5246' },
];

export interface DemoTurn {
  /** Index into PARTICIPANTS. */
  speaker: number;
  original: string;
  translation: string;
  /** Language the translation is written in. */
  to: string;
}

export const DEMO_TURNS: readonly DemoTurn[] = [
  { speaker: 1, original: 'Wir brauchen bis Freitag mehr Zeit.', translation: 'We need more time until Friday.', to: 'EN' },
  { speaker: 3, original: 'Then the draft review moves to Friday.', translation: 'Taslak incelemesi cumaya kayıyor.', to: 'TR' },
  { speaker: 0, original: 'Bütçeyi ben onaylayacağım.', translation: 'I will approve the budget.', to: 'EN' },
  { speaker: 2, original: 'سأرسل الملاحظات اليوم.', translation: 'I will send the notes today.', to: 'EN' },
];

/** What Minuvo notes shows after each turn (same order as DEMO_TURNS). */
export const DEMO_NOTES = {
  summary: 'The draft needs more time. The budget still needs approval.',
  decision: 'Draft review moves to Friday',
  action: { who: 'Selin', what: 'Approve the budget', when: 'Friday' },
  keywords: ['budget', 'draft', 'Friday'],
} as const;

// Roughly twice the pace of a real speaker, so the loop feels lively; each caption pair still
// stays on screen for at least MIN_PAIR_SECONDS (from its first translated word to the next speaker).
export const ORIGINAL_WPS = 6.4; // original words per second
export const TRANSLATION_WPS = 7.6;
const GAP = 0.18; // seconds between the end of the original and the first translated word
const NOTE_DELAY = 0.15; // seconds after the translation before its note appears
const HOLD = 1.3; // seconds a finished turn stays before the next speaker
export const MIN_PAIR_SECONDS = 1.8;

const words = (s: string): string[] => s.split(' ');

export function turnTimes(turn: DemoTurn) {
  const origEnd = words(turn.original).length / ORIGINAL_WPS;
  const transStart = origEnd + GAP;
  const transEnd = transStart + words(turn.translation).length / TRANSLATION_WPS;
  return { origEnd, transStart, transEnd, noteAt: transEnd + NOTE_DELAY, total: transEnd + HOLD };
}

export const DEMO_CYCLE = DEMO_TURNS.reduce((sum, turn) => sum + turnTimes(turn).total, 0);

export interface DemoState {
  turn: number;
  /** Words of the original that are visible. */
  originalWords: number;
  translationWords: number;
  /** How many notes items are visible (0..4). */
  notes: number;
}

/** State at time t (seconds). Loops forever. */
export function demoState(t: number): DemoState {
  let time = ((t % DEMO_CYCLE) + DEMO_CYCLE) % DEMO_CYCLE;
  for (let i = 0; i < DEMO_TURNS.length; i++) {
    const turn = DEMO_TURNS[i]!;
    const times = turnTimes(turn);
    if (time < times.total || i === DEMO_TURNS.length - 1) {
      return {
        turn: i,
        originalWords: Math.min(words(turn.original).length, Math.ceil(time * ORIGINAL_WPS)),
        translationWords: Math.min(
          words(turn.translation).length,
          Math.max(0, Math.ceil((time - times.transStart) * TRANSLATION_WPS)),
        ),
        notes: i + (time >= times.noteAt ? 1 : 0),
      };
    }
    time -= times.total;
  }
  throw new Error('unreachable');
}

/** Two states with the same key paint the same pixels, so the canvas can skip the redraw. */
export function demoKey(s: DemoState): string {
  return `${s.turn}|${s.originalWords}|${s.translationWords}|${s.notes}`;
}

// ---------------------------------------------------------------- painter

const C = {
  text: '#211912',
  bg: '#fef5ef',
  surface: '#f4ebe5',
  primary: '#a45d1c',
  accent: '#147d6c',
  border: '#e3dbd5',
  amber: '#e8a868',
  sand: '#f4d8c4',
  jade: '#d6efe9',
};
const HEADING = '"Epilogue Variable", system-ui, sans-serif';
const BODY = '"Nunito Variable", "Segoe UI", system-ui, sans-serif';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of words(text)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Draws a pill and returns its width. */
function chip(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, ink: string, size = 22) {
  ctx.font = `700 ${size}px ${BODY}`;
  const w = ctx.measureText(text).width + 22;
  ctx.fillStyle = fill;
  roundRect(ctx, x, y, w, size + 14, (size + 14) / 2);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 11, y + (size + 14) / 2 + 1);
  return w;
}

const BAR_SHAPES = [
  [0.3, 0.3, 0.3, 0.3, 0.3],
  [0.5, 1, 0.65, 0.9, 0.4],
  [0.9, 0.5, 1, 0.45, 0.8],
  [0.6, 0.85, 0.45, 1, 0.55],
];

function panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = 'rgba(255,250,246,0.96)';
  roundRect(ctx, x, y, w, h, 22);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.border;
  ctx.stroke();
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  p: Participant,
  x: number,
  y: number,
  w: number,
  h: number,
  speaking: boolean,
  pulse: number,
) {
  ctx.save();
  roundRect(ctx, x, y, w, h, 20);
  ctx.clip();
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, '#fffaf6');
  g.addColorStop(1, C.surface);
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  // Shoulders and head in the participant tint, then the initial.
  const cx = x + w / 2;
  const cy = y + h * 0.44;
  const r = Math.min(w, h) * 0.2;
  ctx.fillStyle = p.tint;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.ellipse(cx, y + h + r * 0.4, r * 2.1, r * 1.9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = p.ink;
  ctx.font = `700 ${Math.round(r * 0.95)}px ${HEADING}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(p.name[0]!, cx, cy + 2);
  ctx.restore();

  // Name label.
  ctx.font = `700 22px ${BODY}`;
  const lw = ctx.measureText(p.name).width;
  ctx.fillStyle = 'rgba(255,250,246,0.94)';
  roundRect(ctx, x + 14, y + h - 46, lw + 24, 32, 16);
  ctx.fill();
  ctx.fillStyle = C.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(p.name, x + 26, y + h - 29);

  if (speaking) {
    // Amber ring and a small audio bar.
    ctx.lineWidth = 5;
    ctx.strokeStyle = C.amber;
    roundRect(ctx, x + 2.5, y + 2.5, w - 5, h - 5, 18);
    ctx.stroke();
    ctx.fillStyle = C.amber;
    roundRect(ctx, x + w - 62, y + 14, 48, 34, 17);
    ctx.fill();
    ctx.fillStyle = C.text;
    BAR_SHAPES[pulse % BAR_SHAPES.length]!.forEach((v, i) => {
      const bh = 6 + v * 16;
      roundRect(ctx, x + w - 54 + i * 8, y + 31 - bh / 2, 4, bh, 2);
      ctx.fill();
    });
  } else {
    ctx.lineWidth = 2;
    ctx.strokeStyle = C.border;
    roundRect(ctx, x + 1, y + 1, w - 2, h - 2, 19);
    ctx.stroke();
  }
}

function drawCaption(ctx: CanvasRenderingContext2D, s: DemoState, x: number, y: number, w: number, h: number) {
  const turn = DEMO_TURNS[s.turn]!;
  const p = PARTICIPANTS[turn.speaker]!;
  panel(ctx, x, y, w, h);

  const pad = 26;
  ctx.font = `700 26px ${HEADING}`;
  ctx.fillStyle = C.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(p.name, x + pad, y + 38);
  const nameW = ctx.measureText(p.name).width;
  chip(ctx, `${p.lang} to ${turn.to}`, x + pad + nameW + 14, y + 20, C.sand, C.primary, 19);

  const original = words(turn.original).slice(0, s.originalWords).join(' ');
  const translation = words(turn.translation).slice(0, s.translationWords).join(' ');
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 34px ${BODY}`;
  ctx.fillStyle = C.text;
  ctx.direction = p.rtl ? 'rtl' : 'ltr';
  ctx.textAlign = p.rtl ? 'right' : 'left';
  ctx.fillText(original, p.rtl ? x + w - pad : x + pad, y + 100);
  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.font = `700 38px ${BODY}`;
  ctx.fillStyle = C.accent;
  ctx.fillText(translation, x + pad, y + 158);
}

function drawNotes(ctx: CanvasRenderingContext2D, s: DemoState, x: number, y: number, w: number, h: number) {
  panel(ctx, x, y, w, h);
  const pad = 24;
  // Header with the two-ring mark.
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.amber;
  ctx.beginPath();
  ctx.arc(x + pad + 12, y + 38, 11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = C.accent;
  ctx.beginPath();
  ctx.arc(x + pad + 24, y + 38, 11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = C.text;
  ctx.font = `700 26px ${HEADING}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Minuvo notes', x + pad + 46, y + 38);

  const inner = w - pad * 2;
  let cy = y + 76;
  const label = (text: string) => {
    ctx.font = `700 17px ${BODY}`;
    ctx.fillStyle = C.accent;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText(text, x + pad, cy + 16);
    cy += 30;
  };
  const paragraph = (text: string, font: string) => {
    ctx.font = font;
    ctx.fillStyle = C.text;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    for (const line of wrap(ctx, text, inner)) {
      ctx.fillText(line, x + pad, cy + 22);
      cy += 32;
    }
  };

  if (s.notes >= 1) {
    label('SUMMARY');
    paragraph(DEMO_NOTES.summary, `600 24px ${BODY}`);
    cy += 14;
  }
  if (s.notes >= 2) {
    label('DECISION');
    paragraph(DEMO_NOTES.decision, `700 25px ${BODY}`);
    cy += 14;
  }
  if (s.notes >= 3) {
    label('ACTION');
    const a = DEMO_NOTES.action;
    const whoW = chip(ctx, a.who, x + pad, cy, C.sand, C.primary, 22);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = C.text;
    ctx.font = `600 24px ${BODY}`;
    ctx.fillText(a.what, x + pad + whoW + 12, cy + 27);
    cy += 48;
    chip(ctx, a.when, x + pad, cy, C.jade, C.accent, 20);
    cy += 58;
  }
  if (s.notes >= 4) {
    label('KEYWORDS');
    let kx = x + pad;
    for (const k of DEMO_NOTES.keywords) kx += chip(ctx, k, kx, cy, C.surface, C.text, 21) + 10;
  }
}

export function drawScreen(ctx: CanvasRenderingContext2D, w: number, h: number, s: DemoState): void {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(w * 0.9, h * 0.02, 10, w * 0.9, h * 0.02, w * 0.6);
  glow.addColorStop(0, 'rgba(232,168,104,0.35)');
  glow.addColorStop(1, 'rgba(232,168,104,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Window bar.
  ctx.fillStyle = 'rgba(33,25,18,0.22)';
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(40 + i * 22, 34, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = C.text;
  ctx.font = `700 24px ${HEADING}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Budget review', 126, 35);
  ctx.fillStyle = C.accent;
  ctx.font = `700 20px ${BODY}`;
  // Placed from its right edge (same margin as the cards), so it cannot run off the panel in any font.
  const status = 'Minuvo is listening';
  const statusX = w - 28 - ctx.measureText(status).width;
  ctx.fillText(status, statusX, 36);
  ctx.beginPath();
  ctx.arc(statusX - 16, 35, 7, 0, Math.PI * 2);
  ctx.fill();

  const left = 28;
  const top = 70;
  const gap = 16;
  const leftW = 824;
  const tileW = (leftW - gap) / 2;
  const tileH = 232;
  const turn = DEMO_TURNS[s.turn]!;
  const speaking = s.originalWords < words(turn.original).length || s.translationWords === 0;
  PARTICIPANTS.forEach((p, i) => {
    const tx = left + (i % 2) * (tileW + gap);
    const ty = top + Math.floor(i / 2) * (tileH + gap);
    const active = i === turn.speaker;
    drawTile(ctx, p, tx, ty, tileW, tileH, active, active && speaking ? 1 + ((s.originalWords + 1) % 3) : 0);
  });

  const capY = top + tileH * 2 + gap * 2;
  drawCaption(ctx, s, left, capY, leftW, h - capY - 28);
  drawNotes(ctx, s, left + leftW + gap, top, w - (left + leftW + gap) - 28, h - top - 28);
}
