# Zoom web client DOM fixtures

Hand-built, anonymised HTML that follows the DOM shapes public projects report for the Zoom web client (sources at the top
of `extension/src/meet/platforms/zoom/selectors.ts`). They are NOT recordings of a live call. Names are made up.
Zoom's page has no participant id on tiles (except possibly `video-player[node-id]`), so ids are derived from the name.

| File | Shape |
| --- | --- |
| `speaker-view.html` | large tile repeating the dominant speaker + one thumbnail frame per person, `--active` on the talker |
| `gallery.html` | gallery frames with `video-player[node-id]`, `--active` modifier on the talker (unverified shape) |
| `participants-pane.html` | thumbnails + the participants pane: rows with "(Host, me)" aria-label and the speaking icon |
| `share-view.html` | someone shares: share player plus thumbnails; the share container is not a person |
| `nested-and-junk.html` | a frame nested in a frame, status lines, placeholders |
