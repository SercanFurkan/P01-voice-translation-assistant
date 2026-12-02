# Style lock: Minuvo (AI Meeting Assistant)

Status: 2026-11-29 morning, user switched to a light palette: L1 "Ember Light" (same amber + jade identity, warm cream ground).
Supersedes the dark "Ember Glass" colour contract below; type, glass and direction rules still apply.

## Color contract (generate_palette.py --mood warm --mode light --seed 7)
- text #211912 · bg #fef5ef · surface #f4ebe5 · primary #a45d1c · on-primary #ffffff
- secondary #f4d8c4 · accent #147d6c · border #e3dbd5
- Text-safe (>=4.5): text/bg, text/surface, text/border, primary/on-primary, accent/on-primary, bg/primary, bg/accent
- UI-safe (>=3.0): surface/primary, surface/accent, primary/border, accent/border, text/accent, text/primary
- Decorative only: bg/border, surface/border, bg/surface, primary/accent
- Glass on light: frosted warm white panels, e.g. rgba(255,250,246,.55) with a 1px rgba(255,255,255,.8) edge and a soft warm shadow; readable transcript panel near-opaque (alpha >= .9).
- Glow light in backgrounds: amber #e8a868 and jade #6fcab7 at low opacity.
- Light only. No dark toggle for now.

---

## Previous (dark, superseded 2026-11-29)

Status: direction chosen 2026-11-29 (direction C, "Ember Glass"). Not yet built.

## Direction contract
- Thesis: a two-language meeting becomes one clear transcript plus the notes you did not have time to take.
- Visual lane: warm dark, frosted glass panels over soft amber and jade light.
- Risk: glass must never cost readability on the live transcript screen (lighter blur, higher panel opacity there).

## Color contract (generate_palette.py --mood warm --mode dark --seed 7)
- text #fcefe6 · bg #0e0906 · surface #19130f · primary #aa6323 · on-primary #ffffff
- secondary #3e2818 · accent #2cb69e · border #251f1b
- Text-safe: text/bg, text/surface, bg/accent, surface/accent, primary/on-primary (re-run check_contrast.py --matrix before adding pairings).

## Type
- Headings: Epilogue (500/700). Body: Nunito (400/600).

## Dark mode
- Dark only for the first build. No light toggle (decision open for later).
