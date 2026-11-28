/** The caption demo shown on the laptop screen. Pure timing logic plus a canvas painter. */
export const DEMO_LINES: ReadonlyArray<{ tr: string; en: string }> = [
  { tr: 'Taslağı cuma günü gözden geçirelim.', en: "Let's review the draft on Friday." },
  { tr: 'Bütçeyi Selin onaylayacak.', en: 'Selin will approve the budget.' },
];

const TYPE_SPEED = 28; // characters per second
const EN_DELAY = 0.5; // seconds after the Turkish line finishes
const HOLD = 1.6; // seconds a finished pair stays before the next one
export const DEMO_CYCLE = pairDuration(0) + pairDuration(1);

function pairDuration(i: number): number {
  const line = DEMO_LINES[i % DEMO_LINES.length]!;
  return line.tr.length / TYPE_SPEED + EN_DELAY + line.en.length / TYPE_SPEED + HOLD;
}

export interface DemoFrame {
  /** Already finished pairs plus the one being typed. */
  rows: Array<{ tr: string; en: string }>;
}

/** Text visible at time t (seconds). Loops forever; the second pair stacks under the first. */
export function demoFrame(t: number): DemoFrame {
  let time = ((t % DEMO_CYCLE) + DEMO_CYCLE) % DEMO_CYCLE;
  const rows: DemoFrame['rows'] = [];
  for (let i = 0; i < DEMO_LINES.length; i++) {
    const line = DEMO_LINES[i]!;
    const trTime = line.tr.length / TYPE_SPEED;
    const enStart = trTime + EN_DELAY;
    const enTime = line.en.length / TYPE_SPEED;
    const trChars = Math.min(line.tr.length, Math.floor(Math.max(0, time) * TYPE_SPEED));
    const enChars = Math.min(line.en.length, Math.floor(Math.max(0, time - enStart) * TYPE_SPEED));
    if (time >= 0) rows.push({ tr: line.tr.slice(0, trChars), en: time >= enStart ? line.en.slice(0, enChars) : '' });
    time -= trTime + EN_DELAY + enTime + HOLD;
    if (time < 0) break;
  }
  return { rows };
}

export function drawScreen(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#1d140e');
  bg.addColorStop(1, '#120c08');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Soft light in the corner, same family as the page background.
  const glow = ctx.createRadialGradient(w * 0.85, h * 0.05, 10, w * 0.85, h * 0.05, w * 0.7);
  glow.addColorStop(0, 'rgba(224,145,78,0.35)');
  glow.addColorStop(1, 'rgba(224,145,78,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Window chrome.
  const pad = w * 0.06;
  ctx.fillStyle = 'rgba(252,239,230,0.28)';
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(pad + i * 22, pad * 0.8, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#2cb69e';
  ctx.font = '700 26px "Nunito Variable", system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('LIVE CAPTIONS', pad, pad * 1.9);

  const { rows } = demoFrame(t);
  let y = h * 0.36;
  rows.forEach((row, i) => {
    const last = i === rows.length - 1;
    ctx.globalAlpha = last ? 1 : 0.55;
    ctx.fillStyle = '#fcefe6';
    ctx.font = '700 58px "Epilogue Variable", system-ui, sans-serif';
    ctx.fillText(row.tr, pad, y);
    ctx.fillStyle = '#2cb69e';
    ctx.font = '600 48px "Nunito Variable", system-ui, sans-serif';
    ctx.fillText(row.en, pad, y + 70);
    y += 200;
  });
  ctx.globalAlpha = 1;
}
