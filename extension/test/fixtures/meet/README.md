# Meet DOM fixtures

Hand-built, anonymised HTML that follows the DOM shapes public projects report for Google Meet (sources are listed at
the top of `extension/src/meet/selectors.ts`). They are NOT recordings of a live call: nobody on this team has joined a
real Meet from this repo yet. Names are made up (`Ada Example`, ...), ids are `spaces/AAA/devices/<n>`.

When `extension/tools/meet-probe.js` has been run on a real call, add the real (anonymised) structure here as a new file
and a test next to the others; do not edit these to "fit" a change in the code.

| File | Shape |
| --- | --- |
| `grid-meter.html` | grid of 4 camera tiles (one is self), voice indicator `[jsname="QgSmzd"]`, icon ligature spans as name noise |
| `grid-leaf-meter.html` | same grid, but the meter is an anonymous text-less leaf `div` (no jsname) |
| `spotlight-sidebar.html` | one person pinned (main tile) and the same person again in the filmstrip, plus two other filmstrip tiles |
| `presentation.html` | a screen-share tile (own media id) next to the presenter's camera tile and a presentation tile named "(Presenting)" |
| `people-list.html` | 2 grid tiles + People panel rows, one person only in the list (not in the grid), "(You)" row |
| `explicit-attrs.html` | semantic hooks: `data-is-speaking`, `data-audio-level`, aria-label "<name> is speaking" |
| `legacy-classes.html` | older build: `data-self-name`, obfuscated speaking classes (`Oaajhc`), silent meter class `gjg47c` |
