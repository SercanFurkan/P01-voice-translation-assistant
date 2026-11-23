# Design Brief: Meeting Translator

Owner: design. Audience: frontend developer. Status: proposal for the UI redesign phase.
Scope: visual language, tokens, components, every screen and state, microcopy, accessibility.
Nothing here changes behaviour or the protocol; every function listed in section 3 must survive.

Design read: a long-running, calm reading tool for people sitting in a meeting. Text is the product.
Dials (taste-skill): variance 4, motion 3, density 5. Restrained, quiet, legible for an hour.

---

## 1. Reference

### Primary: Granola (granola.ai)

Hero screenshot: `data/ui-research/granola-home-1440.png`

Granola is a meeting-notes product. Its UI looks like a quiet paper notepad: off-white surfaces with a faint
green tint, an olive accent, a reading serif for titles and a clean sans for the content. It is the closest
match to our job (listen to a meeting, then hand over structured notes) and it already shares the olive
direction of our current palette. So this is an evolution, not a rewrite.

What we borrow:
- Paper-like reading canvas: the transcript and notes live on a slightly sunken, tinted sheet, and the chrome around it stays neutral (`granola-notes-enhancing-1440.png`, `granola-in-meeting-1440.png`).
- A serif title with a sans body: the meeting/notes title is set like a document heading (`granola-before-meeting-1440.png`).
- The floating status pill at the bottom of the sheet ("Transcribing", "Generate notes"): this becomes our **control dock** (`granola-in-meeting-1440.png`, `granola-home-1440.png`).
- Pill-shaped primary buttons in deep olive, and one secondary pill (`granola-home-1440.png`).
- Notes structure: short headings, plain bullets, action rows with a small tinted icon tile (`granola-after-meeting-notes-1440.png`, `granola-after-meeting-actions-1440.png`).
- Dark sections use a warm charcoal, not blue-black (`granola-dark-testimonials-1440.png`).

### Secondary 1: Linear (linear.app) for the dark theme and information density
`linear-home-1440.png`, `linear-app-activity-1440.png`, `linear-app-390.png`
- Dark surfaces separated by 1px hairlines and a 2-3% lightness step instead of shadows.
- Small, muted metadata lines (time, actor) next to primary text; activity-feed rhythm fits our transcript.
- Compact status glyphs that carry real state.

### Secondary 2: Vercel (vercel.com) for restraint
`vercel-home-1440.png`
- Monochrome chrome, one accent, Geist typography, crisp 1px borders, black/white pill CTAs.
- Proof that a single accent plus excellent type is enough.

### Rejected
- Otter (`otter-home-1440.png`, `otter-transcription-1440.png`): saturated blue, marketing collage; the app UI isn't visible without logging in.
- Fireflies (`fireflies-home-1440.png`): purple gradient night sky, mascot. Too loud for an hour of reading.
- Stripe (`stripe-home-1440.png`): beautiful gradients, but marketing energy we don't need.
- Raycast (`raycast-home-1440.png`): dark-only, dramatic hero. Good to note: no open/close animation on frequent actions.

All screenshots: section 12.

---

## 2. Design principles

1. **Text is the interface.** Transcript and notes get the best type, the most space and the strongest contrast. Chrome steps back.
2. **Translation first, original close by.** In each row, the translation is the strongest line (ink, larger); the original sits beside it at desktop and above it on mobile, muted but fully legible.
3. **Calm under change.** New text arrives without jumps: no layout shift, no flashing, and a quiet 200ms fade only for the newest line. Status changes are shown, never shouted.
4. **One place for controls.** Every in-session action lives in one floating dock at the bottom. Nothing important hides in the header.
5. **Honest state.** Every state (draft, translating, failed, gap, reconnecting, mock) has its own clear look and wording. No fake progress.
6. **Same app at 320px and 1440px.** Single column on phones, no horizontal scroll, touch targets at least 44px.
7. **Light and dark are equals.** Both themes are designed and checked against AA. The user can override the system theme.

---

## 3. Function inventory (must be preserved)

| Area | Function | Where today |
|---|---|---|
| Setup | Source / target language selects, server defaults applied if the user never chose | SetupPanel, App |
| Setup | Swap languages button | SetupPanel `.swap` |
| Setup | Bidirectional toggle with a dynamic description | SetupPanel Toggle |
| Setup | Mic / meeting tab source toggles, disabled when unsupported | SetupPanel |
| Setup | Hints: insecure context, browser unsupported for tab, tab-sharing instruction, headphones | SetupPanel `.setup-hint` |
| Setup | Validation messages (same language, no source, no capture) and disabled start | `validateSetup` |
| Setup | Config loading text, config error with retry | SetupPanel |
| Setup | Settings persisted in localStorage (`p01.settings.v1`) | settings.ts |
| Setup | Privacy line ("Bu uygulama ses dosyası kaydetmez.") | SetupPanel |
| Global | Skip link, heading focus on screen change, beforeunload guard while running | App |
| Global | MOCK / mixed service badge with explanation | StatusBar `ServiceModeBadge` |
| Global | Banners: severity info/warning/error, actions retry / reshare / tab-only / new-session, dismiss | Banners, messages.ts |
| Global | **Font-size control A/A+/A++: REMOVE** (also drop `fontSize` from settings, ignore stored value) | FontSizeControl |
| Global | **Light/dark theme toggle: ADD** (system / light / dark, persisted) | new |
| Live | Language direction line (one-way vs two-way, with screen-reader text) | App `.session-direction` |
| Live | Status: connection, speech recognition, translation, latency tooltip | StatusBar |
| Live | Progress text: requesting audio / connecting / ending | App `.session-progress` |
| Live | Mic mute toggle (`aria-pressed`), tab active / missing state, reshare tab, audio level meter | SessionToolbar |
| Live | Cancel start (while starting), "Bitir ve özetle" (live), disabled "Bitiriliyor…" (ending) | SessionToolbar |
| Live | Download .md / .txt during the session | SessionToolbar `DownloadLinks compact` |
| Live | Headphones hint when mic + tab are both active | App `.live-hint` |
| Transcript | `role=log`, `aria-live=off`, focusable scroller | TranscriptView |
| Transcript | Auto-follow, jump to latest ("En yeni satıra git") when scrolled up | TranscriptView |
| Transcript | Partial original (Taslak), draft translation, "Cümle tamamlanınca çevrilecek" | TranscriptView |
| Transcript | Translation states: pending (Çevriliyor…), streaming (Taslak), skipped, failed + retry, refused, incomplete | TranscriptView |
| Transcript | Audio gap separator | TranscriptView `Gap` |
| Transcript | Language tags per cell, `lang` and `dir="auto"` on text (RTL for Arabic) | TranscriptView |
| Transcript | Empty states: preparing / live / ended | TranscriptView |
| End | Completed / interrupted heading, end reason, duration, segment count | EndPanel |
| End | Download transcript .md / .txt, new session | EndPanel |
| Notes | Pending, not started + create, failed + retry (focus returns to heading), ready, mock note | SummaryPanel |
| Notes | Overview, key points, decisions, action items (owner / task / due with "Belirtilmedi") | SummaryPanel |
| Notes | Download notes .md | SummaryPanel |
| Notes | **New:** open questions, notes language (source / target / both, default Turkish) | depends on architect |
| Notes | **Optional new:** live notes during the meeting | depends on architect |

---

## 4. Design tokens

### 4.1 Fonts

| Role | Family | Package | Why |
|---|---|---|---|
| UI + transcript | **Geist** (variable) | `@fontsource-variable/geist` | Neutral, highly legible, crisp at 14-22px, self-hosted (no Google request at runtime), covers Latin Extended **and Cyrillic** (Turkish, German, French, Spanish, Italian, Portuguese, Dutch, Russian). |
| Titles + notes headings | **Literata** (variable, optical size) | `@fontsource-variable/literata` | Literata is a serif designed for long reading on screens. The notes are a document, which justifies a reading serif (the Granola move). Covers Latin Ext, Cyrillic, Greek. Not used for any controls. |
| Arabic (RTL) fallback | system | none | Neither font has Arabic. The stack falls through to `"Noto Sans Arabic", "Geeza Pro", "Segoe UI"`, which ship with the OS. |

Import once in `main.tsx`:
```ts
import '@fontsource-variable/geist';
import '@fontsource-variable/literata';
```
Fontsource's CSS uses `unicode-range`, so the browser only downloads the subsets it needs (Latin for TR/EN). Add one line per package to `docs/DECISIONS.md`.
Timestamps use `font-variant-numeric: tabular-nums`. Check that Geist renders tabular figures; if it doesn't, use `@fontsource-variable/geist-mono` for `.segment__time` only.

### 4.2 Colors (paste into `:root`)

Contrast was measured with the WCAG 2.x formula; ratios are in the comments. Body text needs 4.5:1, UI boundaries and focus need 3:1.

```css
:root {
  color-scheme: light;

  /* Surfaces */
  --bg: #FAFAF6;              /* page */
  --surface: #FFFFFD;         /* cards, dock, app bar */
  --surface-sunken: #F3F4EC;  /* transcript sheet, notes sheet (Granola paper) */
  --surface-hover: #F0F1E8;
  --overlay: rgb(29 32 25 / 0.36); /* sheet/drawer scrim */

  /* Text */
  --text: #1D2019;            /* 15.77 on bg, 14.90 on sunken */
  --text-muted: #575C50;      /* 6.58 on bg, 6.21 on sunken: originals, labels */
  --text-faint: #686D60;      /* 5.09 on bg, 4.81 on sunken: timestamps, meta */

  /* Lines */
  --border: #E2E4DA;          /* decorative separators only */
  --border-strong: #C8CBBE;   /* card outlines */
  --control-border: #868B7C;  /* inputs, toggles, secondary buttons: 3.50 on surface (3:1 ok) */

  /* Accent: olive (one accent, used everywhere) */
  --accent: #4A5C10;          /* primary button bg; text on it 7.12 */
  --accent-hover: #3C4B0B;    /* 9.14 */
  --on-accent: #FAFBF2;
  --accent-ink: #3F4F0B;      /* accent used as text/links: 8.60 on bg */
  --accent-soft: #ECF0D6;     /* selected segment, tag bg: accent-ink on it 7.71 */
  --highlight: #C5D85A;       /* lime: live dot, draft caret, text selection. Never as text on light bg */

  /* Status */
  --ok: #2F6B2C;   --ok-soft: #E6F1E2;      /* 6.43 / 5.53 */
  --warn: #7F5200; --warn-soft: #FBF0D9;    /* 6.75 / 5.97 */
  --danger: #A0352A; --danger-soft: #FBE9E5;/* 6.91 / 5.89 */
  --info: var(--text-muted); --info-soft: var(--surface-sunken);

  /* Focus */
  --focus: #4A5C10;           /* 7.09 on bg */
  --focus-ring: 0 0 0 2px var(--bg), 0 0 0 4px var(--focus);
}

/* Dark theme. JS always sets data-theme on <html> (see note below). */
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #121410;
  --surface: #181A15;
  --surface-sunken: #0F110D;
  --surface-hover: #22251E;
  --overlay: rgb(0 0 0 / 0.55);

  --text: #ECEEE4;            /* 15.81 on bg */
  --text-muted: #A9AE9E;      /* 7.71 on surface */
  --text-faint: #8E9384;      /* 5.56 on surface */

  --border: #2A2E25;
  --border-strong: #3B4034;
  --control-border: #747A69;  /* 3.95 on surface */

  --accent: #C2D46A;          /* lime-olive; text on it 10.40 */
  --accent-hover: #D1E17F;
  --on-accent: #1A1F05;
  --accent-ink: #C9DA78;      /* 11.51 on surface */
  --accent-soft: #272E12;     /* accent-ink on it 9.28 */
  --highlight: #C5D85A;

  --ok: #8CC981;   --ok-soft: #1B2A18;      /* 9.01 / 7.75 */
  --warn: #E5B65A; --warn-soft: #2E2512;    /* 9.33 / 8.04 */
  --danger: #F09487; --danger-soft: #33201C;/* 7.76 / 6.81 */

  --focus: #C2D46A;           /* 11.40 on bg */
}
```
Implementation note: the simplest robust way is to resolve the theme in JS and **always** set
`data-theme="light" | "dark"` on `<html>`. With "Sistem", read `matchMedia('(prefers-color-scheme: dark)')` and
listen for its `change` event. Do the first resolution in a tiny inline script in `index.html` before React mounts,
so the page never flashes the wrong theme. Then CSS needs only `:root` (light) and `:root[data-theme='dark']`.
Fallback without JS: also add `@media (prefers-color-scheme: dark) { :root:not([data-theme]) { … dark values … } }`.
Persist the choice as `p01.theme` = `system | light | dark` (try/catch around storage).

`::selection { background: color-mix(in srgb, var(--highlight) 45%, transparent); color: var(--text); }`

### 4.3 Typography

```css
:root {
  --font-sans: 'Geist Variable', system-ui, -apple-system, 'Segoe UI', 'Noto Sans Arabic', 'Geeza Pro', sans-serif;
  --font-serif: 'Literata Variable', 'Iowan Old Style', Georgia, 'Noto Naskh Arabic', serif;

  --text-xs: 0.75rem;     /* 12  tags, pill labels */
  --text-sm: 0.875rem;    /* 14  secondary UI, hints, table meta */
  --text-base: 1rem;      /* 16  UI body, buttons */
  --text-original: clamp(1rem, 0.95rem + 0.2vw, 1.0625rem);     /* 16-17 original line */
  --text-subtitle: clamp(1.1875rem, 1.05rem + 0.45vw, 1.375rem); /* 19-22 translation line */
  --text-notes: 1.0625rem; /* 17  notes body */
  --text-h3: 1.0625rem;   /* 17  notes section heading, sans 600 */
  --text-h2: 1.5rem;      /* 24  serif: notes title, panel titles */
  --text-h1: clamp(2rem, 1.5rem + 1.8vw, 2.75rem);   /* 32-44 serif: screen titles */
  --text-display: clamp(2.5rem, 1.8rem + 3vw, 4rem); /* 40-64 serif: setup headline only */

  --leading-tight: 1.1;    /* display, h1 */
  --leading-snug: 1.3;     /* h2/h3, buttons */
  --leading-ui: 1.5;       /* UI text */
  --leading-read: 1.55;    /* transcript */
  --leading-notes: 1.65;   /* notes paragraphs */

  --weight-regular: 400;
  --weight-medium: 520;
  --weight-semibold: 620;

  --tracking-display: -0.025em; /* serif display */
  --tracking-ui: -0.006em;
  --measure: 68ch;              /* max line length for notes */
}
body { font: var(--weight-regular) var(--text-base)/var(--leading-ui) var(--font-sans); letter-spacing: var(--tracking-ui); }
```
Rules:
- The serif is only for `h1`, the notes title, and empty-state titles. Everything interactive is sans.
- Translation line: `--text-subtitle`, weight 450, `--text`. Original line: `--text-original`, weight 400, `--text-muted`. Because the A+ control is gone, these defaults are deliberately large.
- No uppercase tracking eyebrows except the transcript column header (one, sticky).
- Emphasis uses weight within the same family, never a font switch.

### 4.4 Spacing, layout, radii, borders, elevation

```css
:root {
  --space-1: 0.25rem;  --space-2: 0.5rem;  --space-3: 0.75rem; --space-4: 1rem;
  --space-5: 1.25rem;  --space-6: 1.5rem;  --space-8: 2rem;    --space-10: 2.5rem;
  --space-12: 3rem;    --space-16: 4rem;

  --gutter: clamp(1rem, 0.5rem + 2.5vw, 2rem);  /* page side padding: 16px at 320-390 */
  --content-max: 76rem;    /* 1216px app width */
  --reading-max: 60rem;    /* transcript sheet when no side panel */
  --side-panel: 22.5rem;   /* live notes / ended sidebar */
  --appbar-h: 3.5rem;      /* 56px */
  --dock-h: 4rem;          /* 64px floating dock */

  /* Radius rule: interactive = pill, containers = 16, fields = 10, tags = 6 */
  --radius-pill: 999px;    /* buttons, dock, status pills, segmented control */
  --radius-field: 10px;    /* selects, text fields, toggle cards */
  --radius-card: 16px;     /* panels, sheets, callouts */
  --radius-tag: 6px;       /* language tags, kbd */

  --hairline: 1px solid var(--border);
  --outline: 1px solid var(--border-strong);

  /* Shadows tinted with the ink hue, never pure black on light */
  --shadow-1: 0 1px 2px rgb(29 32 25 / 0.06);
  --shadow-2: 0 1px 2px rgb(29 32 25 / 0.05), 0 8px 24px -10px rgb(29 32 25 / 0.14);
  --shadow-dock: 0 2px 4px rgb(29 32 25 / 0.06), 0 16px 40px -16px rgb(29 32 25 / 0.30);
}
:root[data-theme='dark'] {
  --shadow-1: inset 0 1px 0 rgb(255 255 255 / 0.03);
  --shadow-2: inset 0 1px 0 rgb(255 255 255 / 0.04), 0 8px 24px -12px rgb(0 0 0 / 0.6);
  --shadow-dock: inset 0 1px 0 rgb(255 255 255 / 0.05), 0 16px 40px -12px rgb(0 0 0 / 0.7);
}
```
Elevation levels: 0 page; 1 sheet (sunken bg, no shadow, hairline); 2 cards and the setup panel (`--shadow-2`); 3 the dock, the jump-to-live pill and the drawers (`--shadow-dock`).
Z-index scale: `--z-sticky: 10` (column header), `--z-dock: 20`, `--z-drawer: 30`, `--z-skip: 40`.

### 4.5 Motion

```css
:root {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --dur-press: 120ms;
  --dur-fast: 160ms;
  --dur-base: 220ms;
  --dur-slow: 300ms;
}
```

| Element | Animation | Why |
|---|---|---|
| Buttons, dock buttons | `:active { transform: scale(0.97) }`, `--dur-press` ease-out | press feedback |
| Hover colors | `background-color, border-color, color` `--dur-fast` ease (only under `@media (hover: hover)`) | feedback |
| Newest final segment | opacity 0→1, translateY(4px)→0, `--dur-base` ease-out, via `@starting-style` on `.segment` | shows where new text arrived |
| Partial text growing | **no animation** (updates many times per second) | avoid jitter |
| Partial → final | color `--text-muted`→`--text`, `--dur-fast` | state change |
| Translation arriving | opacity 0→1 `--dur-base` on the translation `<p>` | state change |
| Draft caret | 2px lime bar after the draft text, opacity blink 1s steps(2) | shows text is still being written |
| Live dot (app bar) | opacity 1↔0.45, 1.6s ease-in-out infinite | recording indicator |
| Level meter | `transform: scaleX()` with `transition: transform 80ms linear` | real-time data |
| Jump-to-live pill | enter opacity + translateY(8px), `--dur-base` ease-out; exit `--dur-fast` | spatial |
| Banners / callouts | enter opacity + translateY(-4px) `--dur-base`; exit not animated | prevents jarring insert |
| Drawer / bottom sheet | translateY(100%)→0 or translateX(100%)→0, `--dur-slow` `--ease-drawer`; exit `--dur-base` | spatial |
| Screen change (setup→live→ended) | content crossfade, opacity `--dur-base` | continuity |
| Notes ready | sections fade in with a 40ms stagger, played once | reveal |
| Notes pending skeleton | shimmer gradient 1.4s linear infinite | loading |
| Theme switch, keyboard-triggered actions | none | frequent action, no animation |

Rules: animate only `transform` and `opacity` (plus color on hover). Never `transition: all`. Never scale from 0.
Jump to live uses `scrollTop` (instant), not smooth scrolling, so the follow logic stays deterministic.

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
  .segment, .jump-live, .callout, .drawer { transform: none !important; }  /* opacity fades stay, ≤160ms */
  .live-dot, .draft-caret, .skeleton { animation: none !important; }       /* static: dot solid, caret visible */
}
```

### 4.6 Focus

```css
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.toggle-card:has(input:focus-visible) { box-shadow: var(--focus-ring); }
```
The ring is never removed, only restyled. It's visible on every surface (focus contrast is at least 7:1 in both themes).

---

## 5. Component inventory

States: D default, H hover, A active/pressed, F focus-visible, X disabled, L loading, E error.

| Component | Spec | States |
|---|---|---|
| **Button / primary** | pill, h 44 everywhere (52 for the setup start button), px 20, `--accent` bg, `--on-accent` text, 15px/600 | H `--accent-hover`; A scale .97; F ring; X 45% opacity + `not-allowed`; L spinner replaces trailing icon, label "Başlatılıyor…", `aria-busy` |
| **Button / secondary** | pill, `--surface` bg, 1px `--control-border`, `--text` | H `--surface-hover`; A; F; X |
| **Button / danger** ("Bitir ve özetle") | pill, `--danger-soft` bg, `--danger` text and border | H bg `--danger` text `--surface`; X while ending ("Bitiriliyor…") |
| **Button / ghost + icon button** | 44×44 hit area, transparent, icon 20px | H `--surface-hover`; F; `aria-label` mandatory |
| **Text link button** (row "Tekrar dene") | `--accent-ink`, underline offset 3px, 14px/520 | H underline thicker; F ring; X hidden when not retryable |
| **Download menu** | secondary pill "İndir" + chevron, opens a popover listing `.md` / `.txt` / notes `.md`; each item is an `<a download>` | popover scales from its trigger (origin-aware), 160ms; Escape closes; arrow keys move |
| **Select (language)** | field radius 10, h 48, 16px, custom chevron, native `<select>` kept | H border `--accent`; F ring; X |
| **Swap button** | 44 round icon button between the two selects; icon rotates 180° on click (`--dur-base`, not with reduced motion) | X when disabled |
| **Toggle card** (bidirectional, mic, tab) | full-width row: icon tile 36 (`--accent-soft`), title + description, switch on the right; whole row clickable | checked: switch `--accent`, row border `--accent` 1px; X: 55% opacity + reason text below; F ring on row |
| **Segmented control** (notes language, theme) | pill track `--surface-sunken`, options h 36, selected option = `--surface` + `--shadow-1` + `--text`; `role="radiogroup"` | H; F; X |
| **Status pill** | pill h 28, 12px, dot 6px + label + value; levels ok / warn / bad / idle | warn pulses nothing; the color alone is not the signal, the text always says it |
| **Live indicator** | lime dot + "Canlı" + elapsed clock (tabular) in app bar | paused when connection is not `connected` (dot `--warn`, text "Yeniden bağlanıyor…") |
| **Mode badge** (MOCK) | pill, `--warn-soft`/`--warn`, text "Deneme modu" or "Karma mod", `title` + visually-hidden explanation | always visible when mock |
| **Callout / banner** | radius 16, soft status bg, 3px start border in status color, icon, title 600, body, actions row, optional dismiss | info / warning / error; role `status` or `alert` (unchanged) |
| **Language tag** | radius 6, 11px/600 caps code ("TR"), `--surface` bg, `--text-muted`; visually-hidden full name | unknown language shows "?" (no dash) |
| **Segment row** | see 7.3 | final / partial / draft / translating / failed / skipped / refused / incomplete |
| **Gap marker** | full-width row, dashed 1px `--border-strong` lines left and right, centered text 13px `--text-faint` with warning icon | static |
| **Level meter** | 56×6 pill track `--border`, bar `--accent`, scaleX | silent: track only, label via `aria-label` |
| **Control dock** | floating pill, `--surface` + `--shadow-dock` + hairline, h 64, max 760px, centered, bottom 16px + safe-area | stage starting / live / ending / fatal |
| **Jump-to-live pill** | primary pill, small (h 36), centered 12px above the dock | appears only when scrolled up |
| **Skeleton** | `--surface-sunken` blocks with radius 6, heights matching real lines | shimmer; static with reduced motion |
| **Spinner** | 14px ring, 1.5px stroke, 700ms linear rotation | used inline only, never as a page loader |
| **Empty state** | centered within the sheet: 40px icon tile, serif title 20px, one-line hint | preparing / live / ended / notes empty |
| **Action item** | desktop: 3-column grid row (owner 180px, task 1fr, due 140px); mobile: card with task first and owner/due as meta | unassigned/no due: "Belirtilmedi" in `--text-faint` |
| **Drawer / bottom sheet** | `<dialog>` with `showModal()`, right drawer ≥768 (width 400), bottom sheet <768 (max-h 85dvh, grab handle) | focus trapped, Escape closes, focus returns to trigger |
| **Theme switch** | segmented 3 options with icons (Sistem / Açık / Koyu) inside the "Görünüm" popover in the app bar | persisted as `p01.theme` |

---

## 6. App shell

```
1440 ─────────────────────────────────────────────────────────────────────────────────────────────
┌────────────────────────────────────────────────────────────────────────────────────────────────┐
│  ≋ Meeting Translator                 [● Canlı 12:43]  TR ⇄ EN              [Deneme modu]  ◐  │ 56px, --surface, hairline
└────────────────────────────────────────────────────────────────────────────────────────────────┘
   brand (left)                        session block (center, only while running)   badge  theme
```
- Brand mark: existing wave icon in an olive 28px rounded square, name 15px/620.
- The center block exists only on the live screen. At <768 it collapses into the live indicator only.
- `◐` opens a small popover with the theme segmented control (`aria-label="Görünüm"`).
- The A/A+/A++ control is gone.

---

## 7. Screens (ASCII wireframes)

Legend: `[ Button ]` primary, `( Button )` secondary, `‹TR›` language tag, `░` skeleton, `▍` draft caret.

### 7.1 Setup

1440:
```
┌ app bar ───────────────────────────────────────────────────────────────────────────────────────┐
│ ≋ Meeting Translator                                                        [Deneme modu]  ◐  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘

   ┌─ left 5/12 ─────────────────────────┐   ┌─ right 7/12: card (--surface, radius 16, shadow-2) ──┐
   │                                     │   │ Toplantı ayarları                         (h2 sans)   │
   │ Canlı toplantı                      │   │ ┌ callout area (errors from last attempt) ─────────┐ │
   │ çevirisi                            │   │ └──────────────────────────────────────────────────┘ │
   │ (display serif, 2 lines)            │   │ Çeviri dilleri                                        │
   │                                     │   │ Konuşulan dil              Çeviri dili                │
   │ Toplantınızı iki dilde takip edin.  │   │ ┌──────────────────┐ (⇄) ┌──────────────────┐        │
   │ Konuşulanları ve çevirilerini aynı  │   │ │ Türkçe         ▾ │     │ İngilizce      ▾ │        │
   │ ekranda okuyun.                     │   │ └──────────────────┘     └──────────────────┘        │
   │                                     │   │ ┌──────────────────────────────────────────────────┐ │
   │ ⛉ Bu uygulama ses dosyası kaydetmez.│   │ │ ⇄  İki yönlü çeviri                         [●─] │ │
   │                                     │   │ │    Her iki dildeki konuşmalar diğer dile...      │ │
   │ How it works (3 small rows,         │   │ └──────────────────────────────────────────────────┘ │
   │ hairline separated, muted):         │   │ Ses kaynakları                                        │
   │ 1 Dilleri seçin                     │   │ ┌──────────────────────────────────────────────────┐ │
   │ 2 Mikrofon ve sekme sesine izin     │   │ │ 🎙 Mikrofon · Sizin sesiniz                  [●─] │ │
   │   verin                             │   │ ├──────────────────────────────────────────────────┤ │
   │ 3 Okuyun; bitince notlarınız hazır  │   │ │ ▭ Toplantı sekmesi · Katılımcılardan gelen   [●─] │ │
   │                                     │   │ └──────────────────────────────────────────────────┘ │
   └─────────────────────────────────────┘   │ ┌ permission explainer (--surface-sunken) ─────────┐ │
                                             │ │ Başlattığınızda tarayıcı iki şey soracak:         │ │
                                             │ │ ① Mikrofon izni: "İzin ver"i seçin.               │ │
                                             │ │ ② Paylaşım penceresi: toplantı sekmesini seçin ve │ │
                                             │ │   "Sekme sesini de paylaş" seçeneğini açın.       │ │
                                             │ │ 🎧 Yankıyı önlemek için kulaklık kullanın.         │ │
                                             │ └───────────────────────────────────────────────────┘ │
                                             │ (validation line, --warn, role=status)                │
                                             │ [ Çeviriyi başlat                                  → ] │ full width pill, h 52
                                             └───────────────────────────────────────────────────────┘
```
- The explainer lists only the steps that apply: mic-only shows ①; tab-only shows ②; when unsupported it is replaced by the browser hint (see 7.8).
- "How it works" (left) is optional decoration with real content; drop it if the left column gets crowded. No images.
- Loading config: selects and toggles show skeleton bars; the button is disabled with "Toplantı ayarları yükleniyor…" under it.

390:
```
┌ app bar ─────────────────────────┐
│ ≋ Meeting Translator     [Deneme] ◐│
└──────────────────────────────────┘
 Canlı toplantı
 çevirisi            (display 40px)
 Toplantınızı iki dilde takip edin...
 ⛉ Bu uygulama ses dosyası kaydetmez.
┌ card (full width, radius 16) ────┐
│ Konuşulan dil                     │
│ ┌──────────────────────────────┐ │
│ │ Türkçe                     ▾ │ │
│ └──────────────────────────────┘ │
│              (⇄)                  │  swap centered between stacked selects
│ Çeviri dili                       │
│ ┌──────────────────────────────┐ │
│ │ İngilizce                  ▾ │ │
│ └──────────────────────────────┘ │
│ ⇄ İki yönlü çeviri          [●─] │
│ 🎙 Mikrofon                  [●─] │
│ ▭ Toplantı sekmesi           [─○] │ disabled on mobile browsers + reason
│ ⓘ Sekme sesi için bilgisayarda   │
│   Chrome veya Edge kullanın.     │
└──────────────────────────────────┘
 [ Çeviriyi başlat               → ]  sticky at bottom of viewport (safe-area), full width
```
At <480 the language selects stack; from 480 up they sit side by side with the swap button between them.

### 7.2 Starting / connecting (permission prompts)

The live layout shows immediately (no separate page). The sheet shows a preparation checklist instead of the empty state:

1440 (sheet content):
```
┌ sheet (--surface-sunken, radius 16) ─────────────────────────────────────────────────────────┐
│                                                                                              │
│                          Oturum hazırlanıyor            (serif 24)                           │
│                                                                                              │
│                ◌  Ses erişimi bekleniyor…   ← current step: spinner, --text                  │
│                   Tarayıcının açtığı pencerede izin verin.                                   │
│                ○  Toplantıya bağlanılıyor   ← upcoming: --text-faint                         │
│                                                                                              │
│                (when tab requested)                                                          │
│                ┌ inline illustration-free hint ────────────────────────────┐                │
│                │ Paylaşım penceresinde toplantı sekmesini seçin ve sekme    │                │
│                │ sesini paylaşma seçeneğini açın.                           │                │
│                └────────────────────────────────────────────────────────────┘                │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
                    ┌ dock ────────────────────────────────────────┐
                    │  ◌ Ses erişimi bekleniyor…   ( × Başlatmayı iptal et ) │
                    └──────────────────────────────────────────────┘
```
- Steps use only signals that exist: `meeting.starting` → step 1 active; `phase === 'starting' && !meeting.starting` → step 1 done (✓ `--ok`), step 2 active. No fake percentages.
- 390: same checklist, left aligned, dock full width.

### 7.3 Live session

1440, default (no side panel):
```
┌ app bar ───────────────────────────────────────────────────────────────────────────────────────┐
│ ≋ Meeting Translator          ● Canlı 12:43 · Türkçe ⇄ İngilizce            [Deneme modu]  ◐  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
  Canlı çeviri (h1 serif 32, visually present but compact)        ● Bağlantı Bağlı  ● Konuşma tanıma Dinliyor  ● Çeviri Hazır
  ┌ callouts (only when present) ────────────────────────────────────────────────────────────────┐
  └──────────────────────────────────────────────────────────────────────────────────────────────┘
  ┌ sheet: --surface-sunken, radius 16, fills height: calc(100dvh - appbar - heading - 112px) ───┐
  │ ZAMAN   ORİJİNAL ‹TR›                         ÇEVİRİ ‹EN›               ← sticky, 12px caps   │
  │                                                                                              │
  │ 00:12   Herkese merhaba, bugün üçüncü         Hello everyone, today we'll talk about the     │
  │         çeyrek planını konuşacağız.           third-quarter plan.                            │
  │                                                                                              │
  │ 00:19   Fiyatlandırma tarafında iki           We have two open questions on the pricing      │
  │         açık sorumuz var.                     side.                                          │
  │                                                                                              │
  │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄  ⚠ Yaklaşık 4 sn ses alınamadı.  ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄                         │
  │                                                                                              │
  │ 00:31 ‹EN› Can we move the launch to             ‹TR› Lansmanı ekime taşıyabilir miyiz?       │
  │         October?                                                                             │
  │                                                                                              │
  │ 00:38   Bence olur ama önce…                  Çeviri kullanılamıyor  Tekrar dene             │
  │                                                                                              │
  │ 00:44   ve satış ekibinin görüşünü   [Taslak] And the sales team's view▍         [Taslak]    │
  │         alalım                                                                               │
  │                                                          (pad-bottom = dock height + 24px)   │
  └──────────────────────────────────────────────────────────────────────────────────────────────┘
                           [ En yeni satıra git ↓ ]          ← only when scrolled up
            ┌ dock (floating pill, max 760, --shadow-dock) ───────────────────────────────────┐
            │ (🎙 Mikrofon Açık) ▬▬▬░░  ▭ Sekme sesi açık │ ( İndir ▾ ) │ [■ Bitir ve özetle ] │
            └──────────────────────────────────────────────────────────────────────────────────┘
```
Segment row anatomy (CSS grid, driven by a **container query** on the sheet, not the viewport):
- `@container transcript (min-width: 720px)`: `grid-template-columns: 4rem minmax(0, 1fr) minmax(0, 1.2fr)`, column gap 32px, row gap 20px. Rows are separated by spacing only (no line per row).
- Narrower: stacked. Line 1 is meta (time, tag), line 2 the original (muted), line 3 the translation (ink, subtitle size).
- Time: `--text-faint`, 13px tabular, aligned to the first baseline.
- The language tag appears in the cell only when it differs from the column's header language (bidirectional speech); otherwise the header carries it. This removes noise.
- The column header shows the session languages; in bidirectional mode it reads "ORİJİNAL" / "ÇEVİRİ" without tags.

Segment states:

| State | Original cell | Translation cell |
|---|---|---|
| Final + translated | `--text-muted` 16-17px | `--text` 19-22px/450 |
| Partial (interim STT) | `--text-muted` + small "Taslak" tag (`--accent-soft`/`--accent-ink`, 11px) | "Cümle tamamlanınca çevrilecek" in `--text-faint` 14px |
| Partial + draft translation | as above | `--text-muted` + draft caret `▍` (lime, blinking) + "Taslak" tag |
| Translation pending | final style | 14px spinner + "Çevriliyor…" `--text-faint` |
| Translation streaming | final style | text in `--text` + "Taslak" tag; no caret |
| Failed (retryable) | final style | "Çeviri kullanılamıyor" `--text-muted` + text link "Tekrar dene" (`--accent-ink`); after a click, the link changes to "Çevriliyor…" |
| Refused / not retryable | final style | "Bu bölüm için çeviri oluşturulamadı" `--text-faint`, no link |
| Skipped (already target language) | final style | "Zaten hedef dilde" `--text-faint`, 14px |
| Incomplete (finished) | final style | "Çeviri tamamlanamadı" `--text-faint` |
| Gap | full-row dashed separator (see component) | |

Status and connection behaviour:
- Status pills sit at the right of the heading row; the latency (`title`) moves into a visible small value on the Çeviri pill at ≥1024 ("1,8 sn"), in `--text-faint`.
- **Reconnecting**: app bar indicator turns `--warn` with "Yeniden bağlanıyor…", the Bağlantı pill goes warn, and a warning callout appears above the sheet ("Bağlantı kesildi. Yeniden bağlanılıyor. Ses kısa süreliğine tarayıcıda bekletiliyor."). The transcript stays readable; nothing is dimmed.
- **Tab audio stopped** (TAB_AUDIO_ENDED / NOT_SHARED): warning callout with "Sekme sesini paylaş" + the dock's tab chip turns into a secondary button "▭ Sekme sesini paylaş" with a `--warn` icon.
- **Mic muted**: the dock mic chip shows the muted icon, "Kapalı", and `--danger-soft` background; the level meter is hidden.
- **Headphones hint**: shown once as a dismissible info callout at session start when mic + tab are both active (no more permanent line).

Dock content by stage:
- starting: progress text + "Başlatmayı iptal et"
- live: mic toggle, level meter, tab state or reshare, download menu, "Bitir ve özetle"
- ending: "◌ Son konuşmalar işleniyor…" + disabled "Bitiriliyor…"; downloads still enabled
- fatal (connection lost for good): "Bağlantı kesildi" + download menu + primary "Yeni toplantı"

390:
```
┌ app bar ──────────────────────────┐
│ ≋            ● Canlı 12:43   [D] ◐ │  [D] = compact mock badge, full text in title + sr-only
└───────────────────────────────────┘
  Türkçe ⇄ İngilizce   ● ● ●  ← three status dots button: opens a sheet with the 3 labelled statuses
 ┌ sheet (edge to edge, radius 0, sunken) ┐
 │ 00:12 · ‹TR›                            │
 │ Herkese merhaba, bugün üçüncü çeyrek    │ muted 16
 │ planını konuşacağız.                    │
 │ Hello everyone, today we'll talk about  │ ink 19
 │ the third-quarter plan.                 │
 │                                         │
 │ ┄┄┄ ⚠ Yaklaşık 4 sn ses alınamadı. ┄┄┄ │
 │                                         │
 │ 00:44 · ‹TR› Taslak                     │
 │ ve satış ekibinin görüşünü alalım       │
 │ Cümle tamamlanınca çevrilecek           │
 └─────────────────────────────────────────┘
        [ En yeni satıra git ↓ ]
 ┌ dock: full width minus 16px gutters ─────┐
 │ (🎙) ▬▬░  (▭)  (⋯)   [■ Bitir]           │  ⋯ opens bottom sheet: İndir .md, .txt, Sekme sesini paylaş
 └──────────────────────────────────────────┘
```
The status-dot button reads "Oturum durumu: Bağlantı Bağlı, Konuşma tanıma Dinliyor, Çeviri Hazır" as its label. Any warn/bad status also shows its text next to the dots so problems never hide behind a tap.

### 7.4 Live notes side panel (optional variant)

Use only if the architect makes notes incremental. Off by default; toggled from the app bar ("Canlı notlar"), persisted per device.

1440 (≥1280: panel docked; 1024-1279: drawer over the content):
```
┌ app bar ─────────────────────────────────────────────────────────── ( ▤ Canlı notlar ) ◐ ┐
├──────────────────────────────────────────────────────────────┬─────────────────────────────┤
│ sheet (transcript, container query switches to stacked when   │ Canlı notlar     güncellendi │
│ narrower than 720px)                                          │                  00:41       │
│                                                               │ Öne çıkanlar                 │
│                                                               │ • Q3 planı gözden geçirildi  │
│                                                               │ • Fiyatlandırmada 2 açık soru│
│                                                               │ Kararlar                     │
│                                                               │ ✓ Lansman ekime taşınıyor    │
│                                                               │ Takip işleri                 │
│                                                               │ ▢ Ayşe · Fiyat önerisi · Cuma│
│                                                               │ Açık sorular                 │
│                                                               │ ? Satış ekibinin görüşü      │
│                                                               │ ░░░░░░░░ (updating skeleton) │
├──────────────────────────────────────────────────────────────┴─────────────────────────────┤
│                         dock (centered under the transcript column)                         │
```
- Panel width `--side-panel`, `--surface`, hairline on the start edge, its own scroll.
- New items fade in; changed items get a 1.2s `--accent-soft` background that fades out (reduced motion: no flash).
- Empty: "Notlar konuşma ilerledikçe burada oluşur."
- Not a live region (it would interrupt reading). One polite announcement per update batch, at most every 60s: "Canlı notlar güncellendi."
- 390: opened from the dock's ⋯ menu as a bottom sheet.

### 7.5 Ending / draining

```
1440: same as live, plus
- thin 2px indeterminate bar at the top of the sheet (--accent, linear 1.2s; reduced motion: static 30% bar)
- app bar indicator: "◌ Bitiriliyor"
- dock: ◌ Son konuşmalar işleniyor…        ( İndir ▾ )   [ Bitiriliyor… ] (disabled)
- mic/tab controls are removed from the dock (audio has stopped: "■ Ses alımı durduruldu")
390: identical in a single column.
```
If the connection is lost while ending: an error callout plus "Yeni toplantı" in the dock (unchanged logic).

### 7.6 Ended with Smart Notes

1440:
```
┌ app bar ───────────────────────────────────────────────────────────────────────────────────────┐
│ ≋ Meeting Translator                                                        [Deneme modu]  ◐  │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
  ┌ main 8/12 ───────────────────────────────────────────────┐  ┌ aside 4/12 (sticky top 80) ───┐
  │ ✓ Toplantı tamamlandı              (h1 serif 36)          │  │ Süre        42:18             │
  │ (end reason line, --text-muted, when present)            │  │ Konuşma bölümü  214           │
  │                                                          │  │ ─────────────────────────────  │
  │ ┌ notes sheet (--surface-sunken, radius 16) ───────────┐ │  │ Not dili                       │
  │ │ Toplantı notları             ( ⤓ Notları indir .md )│ │  │ ( Türkçe | İngilizce | İkisi ) │
  │ │                                                      │ │  │ ─────────────────────────────  │
  │ │ Q3 lansman planı (serif 24, from summary.title)      │ │  │ İndir                          │
  │ │ 23 Kasım · 42 dk · Türkçe ⇄ İngilizce  (meta, faint) │ │  │ ( ⤓ Notlar .md )               │
  │ │                                                      │ │  │ ( ⤓ Döküm .md )                │
  │ │ Overview paragraph, 17/1.65, max 68ch                │ │  │ ( ⤓ Döküm .txt )               │
  │ │                                                      │ │  │ ─────────────────────────────  │
  │ │ Öne çıkanlar                                         │ │  │ [ Yeni toplantı            → ] │
  │ │ • …                                                  │ │  └────────────────────────────────┘
  │ │ • …                                                  │ │
  │ │ Kararlar                                             │ │
  │ │ ✓ Lansman ekim ayına taşındı.                        │ │
  │ │ Takip işleri                                         │ │
  │ │ SORUMLU        İŞ                         SON TARİH   │ │
  │ │ Ayşe Demir     Fiyat önerisini hazırla    Cuma        │ │
  │ │ Belirtilmedi   Satış ekibiyle görüş       Belirtilmedi│ │
  │ │ Açık sorular                                         │ │
  │ │ ? Kurumsal paket fiyatı ne olacak?                   │ │
  │ │ (mock note: "Özet simüle edildi.")                   │ │
  │ └──────────────────────────────────────────────────────┘ │
  │                                                          │
  │ Toplantı dökümü (h2)                   214 bölüm  ( ˅ )  │  collapsible <details>, open by default
  │ ┌ finished transcript sheet (no dock, no jump pill) ───┐ │
  │ └──────────────────────────────────────────────────────┘ │
  └──────────────────────────────────────────────────────────┘
```
Notes language selector:
- Options are built from the session: `languageLabel(source)`, `languageLabel(target)`, "İki dilde". Default Turkish if Turkish is one of the two; otherwise the target language.
- "İki dilde" at ≥1024: each section renders two columns with a language tag header (same grid as the transcript, without the time column). <1024: the sections stack, one language block after the other, each starting with its tag.
- Switching to a language that isn't generated yet shows that column's skeleton, not a full-page spinner. Uses `aria-busy` on the notes sheet.

Notes states:
| State | Look |
|---|---|
| pending | sheet with skeleton: title bar 40%, 3 paragraph lines, 2 headings with 3 bullets each, 2 table rows; caption "Özet hazırlanıyor… Bu işlem sürerken dökümü indirebilirsiniz." |
| not started | empty state: "Bu oturum için henüz özet oluşturulmadı." + secondary "Özet oluştur" |
| failed, retryable | warning callout inside the sheet with title/body from `describeSummaryError` + "Özeti tekrar oluştur"; focus moves to the notes heading on retry (unchanged) |
| failed, not retryable / TRANSCRIPT_EMPTY | info callout, no button |
| ready | content; each empty section shows its "… kaydedilmedi." hint instead of disappearing (Key points can disappear when empty, as today) |
| interrupted session (phase failed) | heading "Toplantı kesintiye uğradı" with a warning icon tile; no notes sheet; downloads + new session |

390:
```
 ✓ Toplantı tamamlandı   (h1 serif 30)
 42:18 · 214 bölüm
 ( İndir ▾ )  [ Yeni toplantı → ]          two buttons in a row, wrap if needed
 Not dili
 ( Türkçe | İngilizce | İkisi )            full-width segmented
┌ notes sheet ──────────────────────────┐
│ Q3 lansman planı                      │
│ Overview …                            │
│ Öne çıkanlar …                        │
│ Takip işleri                          │
│ ┌ card ─────────────────────────────┐ │
│ │ Fiyat önerisini hazırla           │ │ task first (17px)
│ │ Ayşe Demir · Cuma                 │ │ owner · due (14px muted)
│ └───────────────────────────────────┘ │
│ Açık sorular …                        │
└───────────────────────────────────────┘
 ▸ Toplantı dökümü (collapsed by default on mobile)
```

### 7.7 New session

"Yeni toplantı" returns to Setup with the previous values kept (as today). Focus moves to the Setup h1. A
one-time info callout on Setup is optional: none needed, the user just came from there. Downloads of the
old session aren't reachable afterwards, so the button label stays explicit and there's no confirm dialog
(no destructive data: the server keeps the transcript).

### 7.8 Error states

All errors use the callout component with the copy from `messages.ts`. Placement:

| Error | Where | Look / actions |
|---|---|---|
| Mic permission denied (`AUDIO_PERMISSION_DENIED`) | Setup card top | error callout; actions "Tekrar dene", "Yalnızca sekme sesini kullan"; plus a small inline guide row with a lock icon: "Adres çubuğundaki kilit simgesi › Mikrofon › İzin ver" |
| No device (`AUDIO_DEVICE_NOT_FOUND`) | Setup card top | error callout; "Tekrar dene", "Yalnızca sekme sesini kullan"; the mic toggle row gets a `--danger` border |
| Tab audio not shared (`TAB_AUDIO_NOT_SHARED`) | Live, above the sheet | warning callout with "Sekme sesini paylaş"; the dock tab chip turns into the reshare button |
| Tab sharing stopped (`TAB_AUDIO_ENDED`) | Live | same as above |
| Unsupported browser | Setup, inside the sources group | tab toggle disabled at 55% opacity; info hint under it: "Sekme sesi için bilgisayarda Chrome veya Edge kullanın." Mic still works |
| Insecure context | Setup, sources group | warning hint (`--warn-soft`): "Ses paylaşımı için uygulamayı localhost veya HTTPS üzerinden açın." Start disabled |
| Server unreachable at load (config error) | Setup card body replaced | empty state: plug icon, serif title "Sunucuya ulaşılamadı", body, secondary "Tekrar dene" |
| Server lost during live (non-fatal) | Live | warning callout, reconnecting state (7.3) |
| Server lost, fatal / session not found | Live | error callout, dock in fatal stage: downloads + "Yeni toplantı"; transcript stays |
| STT / translation provider problems | Live | warning or error callout; translation problems never hide the original text |
| Session limit / unsupported language | Setup | error callout with "Tekrar dene" |

---

## 8. Microcopy

Keep every string in `copy.ts` and `messages.ts` as is, except:

| Key | Current | Proposed | Why |
|---|---|---|---|
| `summary.title` | Toplantı özeti | **Toplantı notları** | the product now produces structured notes, not just a summary |
| `summary.download` | Özeti indir (.md) | **Notları indir (.md)** | matches the title |
| `summary.pending` | Özet hazırlanıyor… | **Notlar hazırlanıyor…** | same |
| `summary.retry` | Özeti tekrar oluştur | **Notları tekrar oluştur** | same |
| `summary.create` | Özet oluştur | **Notları oluştur** | same |
| `app.fontSize`, `app.size` | | delete | control removed |
| `live.ending` | Son konuşmalar işleniyor… | keep | |
| TranscriptView lang tag fallback | `—` | `?` | no dash glyphs in UI |

New strings (Turkish UI, English code keys):

```ts
notes: {
  openQuestions: 'Açık sorular',
  noOpenQuestions: 'Açık soru kaydedilmedi.',
  language: 'Not dili',
  both: 'İki dilde',
  generatingLanguage: (name: string) => `${name} notlar hazırlanıyor…`,
  live: 'Canlı notlar',
  liveEmpty: 'Notlar konuşma ilerledikçe burada oluşur.',
  liveUpdated: 'Canlı notlar güncellendi.',
  updatedAt: (clock: string) => `Güncellendi ${clock}`,
},
live: {
  indicator: 'Canlı',
  elapsed: (clock: string) => `Geçen süre ${clock}`,
  more: 'Diğer işlemler',
  download: 'İndir',
  preparing: 'Oturum hazırlanıyor',
  permissionHint: 'Tarayıcının açtığı pencerede izin verin.',
},
setup: {
  permissionsTitle: 'Başlattığınızda tarayıcı şunları soracak:',
  permissionMic: 'Mikrofon izni: "İzin ver"i seçin.',
  permissionTab: 'Paylaşım penceresi: toplantı sekmesini seçin ve sekme sesini paylaşma seçeneğini açın.',
  steps: ['Dilleri seçin', 'Mikrofon ve sekme sesine izin verin', 'Okuyun, bitince notlarınız hazır'],
},
end: {
  transcriptToggle: 'Toplantı dökümü',
  notesMarkdown: 'Notlar (.md)',
  transcriptMd: 'Döküm (.md)',
  transcriptTxt: 'Döküm (.txt)',
},
theme: { label: 'Görünüm', system: 'Sistem', light: 'Açık', dark: 'Koyu' },
```
Voice: short, polite "siz" form, functional verbs, no exclamation marks, no em dashes, ellipsis character `…` only for ongoing states.

---

## 9. Accessibility checklist

- [ ] All text/background pairs AA (table in 4.2); UI boundaries and focus ≥3:1; status is never color-only (text label always present).
- [ ] Skip link, `main` focusable, heading focus on screen change (keep current logic).
- [ ] Transcript keeps `role="log"`, `aria-live="off"`, `tabIndex=0`, and a visible focus ring on the sheet. Don't make it a live region.
- [ ] Polite `role="status"` announcements kept: connection changes, notes pending/ready/failed, start progress. Errors use `role="alert"`.
- [ ] Every text node from speech/LLM has `lang` and `dir="auto"`; action-item owner/due use `<bdi>`. Layout uses logical properties (`margin-inline`, `inset-inline`, `border-inline-start`) so Arabic content renders correctly inside an LTR UI.
- [ ] Mic toggle keeps `aria-pressed`; segmented controls are `radiogroup`s with arrow-key support; the download menu is a menu button (Escape closes it, focus returns to the trigger).
- [ ] Drawers use `<dialog>` + `showModal()` (built-in focus trap and Escape).
- [ ] Touch targets ≥44×44 (dock, icon buttons, tags that are clickable).
- [ ] `prefers-reduced-motion` handled (4.5); `prefers-contrast: more` → set `--border` to `--border-strong` and `--text-muted` to `--text`.
- [ ] Zoom to 200% with no loss of content; text spacing overrides don't clip (no fixed heights on text containers; the sheet uses min/max heights).
- [ ] `forced-colors: active`: buttons keep borders (`border: 1px solid ButtonText`), focus uses `Highlight`.
- [ ] `beforeunload` guard while running (unchanged).

## 10. Responsive rules

| Breakpoint | Rule |
|---|---|
| 320-479 | single column, 16px gutters, selects stacked, start button sticky at the bottom, dock full width with the ⋯ menu, transcript sheet edge to edge |
| 480-767 | language selects side by side; dock still compact |
| 768-1023 | Setup still single column (card max 640, centered); dock shows labels; drawers come from the right |
| 1024-1279 | Setup two columns (5/7); ended screen main + aside; live notes as an overlay drawer |
| ≥1280 | live notes panel docked; content max `--content-max` |

- The transcript layout switches with `@container transcript (min-width: 720px)`, so it stays correct with or without the side panel.
- No horizontal scroll at any width: `min-width: 0` on grid children, `overflow-wrap: anywhere` on transcript text, the action table becomes cards under 640px.
- Use `100dvh`, never `100vh`; add `env(safe-area-inset-bottom)` to the dock offset.
- Test widths: 320, 390, 768, 1024, 1280, 1440, in both themes.

## 11. Implementation order (frontend)

1. **Foundation:** add `@fontsource-variable/geist` and `@fontsource-variable/literata` (plus two lines in `docs/DECISIONS.md`), paste the tokens, base element styles, theme attribute + inline no-flash script + theme popover. Remove FontSizeControl, `data-font`, and `fontSize` from settings (tolerate the old stored key).
2. **Primitives:** buttons (4 variants), icon button, select, toggle card, segmented control, callout, status pill, tag, skeleton, spinner, download menu, dialog drawer. Add icons for theme, more, notes, plug and question in the existing `Icon.tsx` style.
3. **Shell:** app bar with the live indicator and mock badge; page layout grid.
4. **Setup screen** incl. permission explainer, validation, config loading/error.
5. **Live screen:** sheet + container-query segment grid + all segment states + gap + jump pill; then the dock with all stages; reconnecting/tab/mute states.
6. **Starting checklist and ending state.**
7. **Ended screen:** heading + aside + notes sheet (all notes states, action items table/cards, open questions behind a data check), notes language selector, collapsible transcript.
8. **Live notes panel** only after the architect confirms incremental notes.
9. **Polish pass:** motion with reduced-motion fallbacks, both themes, a11y checklist, screenshots at 320/390/768/1024/1440 light+dark into `data/ui-review/`. Update component tests for changed copy keys.

## 12. Research screenshots (`data/ui-research/`)

| File | What it shows |
|---|---|
| `granola-home-1440.png` | **Hero.** Granola landing: serif headline, olive pill CTA, the notes window on paper |
| `granola-home-390.png` | Granola mobile hero |
| `granola-notes-enhancing-1440.png` | Notes window during "Enhancing notes"; feature rows with hairlines |
| `granola-before-meeting-1440.png` | Serif document title, meta chip, "Write notes…" sheet |
| `granola-in-meeting-1440.png` | In-meeting view, floating "Transcribing" pill (our dock) |
| `granola-after-meeting-notes-1440.png` | Generated notes, bullet structure |
| `granola-after-meeting-actions-1440.png` | Action rows with tinted icon tiles; lime section |
| `granola-dark-testimonials-1440.png` | Warm charcoal dark section |
| `granola-logos-dark-1440.png` | Dark band, monochrome logos |
| `linear-home-1440.png` | Dark product UI, hairline separation, density |
| `linear-app-activity-1440.png` | Activity feed rhythm: muted meta next to primary text |
| `linear-home-390.png`, `linear-app-390.png` | Linear mobile |
| `vercel-home-1440.png` | Monochrome restraint, Geist, pill CTAs |
| `stripe-home-1440.png` | Rejected: gradient-heavy marketing |
| `raycast-home-1440.png` | Rejected for us: dark-only, dramatic |
| `otter-home-1440.png`, `otter-transcription-1440.png` | Rejected: saturated blue, collage; no app UI visible |
| `fireflies-home-1440.png` | Rejected: purple night sky, mascot |

## 13. Open questions

1. **Live notes:** does the architect make notes incremental? If not, skip 7.4 entirely.
2. **Open questions field:** `MeetingSummary` has no `openQuestions` yet; the section renders only if the field exists.
3. **Notes language "both":** one summary call that returns two languages, or a second call that translates the notes? This affects whether the second column shows a skeleton.
4. **Theme toggle:** the current code has no theme toggle (it follows the system only). This brief adds system/light/dark; confirm that's wanted.
5. **Icons:** the brief keeps the hand-drawn `Icon.tsx` set (consistent 1.65 stroke) instead of adding an icon library. Revisit if more than ~8 new glyphs are needed (then `@phosphor-icons/react`).
