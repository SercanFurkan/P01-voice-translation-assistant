# Style lock: Minuvo (AI Meeting Assistant)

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
