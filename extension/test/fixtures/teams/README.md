# Teams web DOM fixtures

Hand-built, anonymised HTML that follows the DOM shapes public projects report for Microsoft Teams on the web (sources at
the top of `extension/src/meet/platforms/teams/selectors.ts`). They are NOT recordings of a live call. Names are made up.
Teams tiles carry no participant id, so the extension derives an opaque id from the display name.

| File | Shape |
| --- | --- |
| `stage-grid.html` | 3 remote tiles with a speaking-ring outline, the own tile (`myself-video`, no ring), name via data-tid |
| `screen-share.html` | a presenter's share stream (`data-stream-type="ScreenSharing"`) and participants as thumbnails named only by aria-label |
| `junk-names.html` | tiles in transition ("Leaving..."), placeholders, a clock, machine tokens, a duplicate name |
| `roster-pane.html` | the people pane open: rows for people with and without a tile |
