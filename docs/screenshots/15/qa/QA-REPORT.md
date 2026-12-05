# QA report: past meetings & account (#15)

Headless Chromium (Playwright), demo build, branch `feat/15-past-meetings` @ 525ddf7. Screenshots in this folder: `<screen>-<390|1440>-light.png`.
The `prefers-color-scheme: dark` shots were byte-identical to the light ones (32/32 cmp), so only light files are kept. App stays light-only as decided.
`ref-app-home-*` and `ref-setup-*` are reference shots of existing screens (in demo mode /app/new shows "Could not reach the server" because there is no backend; this is a demo artefact, not an #15 bug).

## Functional results
| Check | Result |
|---|---|
| Horizontal overflow at 390 (list, search, empty/error/unavailable, many, account) and 1440 | PASS, scrollWidth == clientWidth everywhere |
| Touch targets >= 44px at 390 (all visible buttons/links/inputs in main, list screen) | PASS, none under 44px |
| Search highlight "istanbul" | PASS, marks land on exactly "İstanbul", "istanbul", "Istanbul", "ISTANBUL" (visible in search shots) |
| Keyboard: Tab order | PASS: skip link, logo, user menu, New meeting, search, Search, filters, ... |
| Keyboard: Enter on Rename opens input focused; Escape cancels and returns focus to the Rename button; Enter saves and focus returns to the Rename button | PASS |
| Visible focus ring | PASS (2px bg + 2px teal box-shadow ring) |
| Dialog focus trap (Tab cycles Keep it <-> Delete meeting only; `:modal`, aria-labelledby set) | PASS |
| **Dialog focus returns to the opener after Escape / "Keep it"** | **FAIL (see bug 1)** |
| Console errors/warnings/pageerrors across all screens | none |
| Console never contains the unique query (`qzxuniq77`) or "istanbul" during searches; no console output at all during search | PASS |

## Bugs
### 1. Focus is not returned to the opener when a dialog is dismissed (medium, accessibility)
- Steps: /app/meetings, focus a row's Delete button, press Enter (dialog opens), press Escape (or click "Keep it"). Same in the account delete dialog.
- Expected: focus goes back to the Delete button (the Dialog doc comment says so).
- Actual: `document.activeElement` is `<body>`; keyboard users restart from the top of the page. The opener is still in the DOM.
- File: `frontend/src/components/Dialog.tsx` lines ~40-52. Cause: `return () => opener?.focus()` (layout-effect cleanup) runs while the native `<dialog>` is still modal (`close()` happens later in the second effect's cleanup), so the page is inert and `focus()` is ignored. Fix: close the dialog first, then focus the opener (e.g. do `dialog.close()` and `opener.focus()` in the same cleanup, in that order, or focus in the second cleanup after `close()`). Add a test that asserts `document.activeElement === opener` after cancel.

### 2. Stale results under a short-query hint (low)
- Steps: search "istanbul" (4 results), change the field to "a", press Search.
- Expected: hint only, or results clearly tied to the old query.
- Actual: red hint appears while the "4 results" for "istanbul" stay below, so the field and the results disagree (search-hint-*.png). Fix in `MeetingsPage.tsx`/`SearchResults.tsx`: hide the old results when the hint shows.

### 3. 390px: the filter block pushes the list below the fold (low, UX)
- At 390 the heading, New meeting, the full-width search + its own Search button row, From/To and Language fill the whole first screen, so no meeting is visible without scrolling (list-390, state-*-390). Suggest: put Search inline next to the input (icon button), or collapse date/language under a "Filters" disclosure on narrow screens (`meetings.css`).

### Notes (not bugs)
- Date inputs render the browser locale `mm/dd/yyyy`; fine for the en UI.
- Intro copy says "reopen" but rows show no obvious open affordance beyond the title text; check the title looks like a link (low).

## Scores (10-point rubric: hierarchy, spacing, type, colour/contrast, consistency, state clarity, 390px, a11y, copy, no "AI look")
| Screen | Score | Why |
|---|---|---|
| Meetings list 1440 | 9.0 | Clear hierarchy, quiet row actions, consistent Ember palette/type with /app/new; "Notes in progress" chip stands out slightly |
| Meetings list 390 | 7.5 | Filters consume the first screen (bug 3); rows themselves good, targets >= 44px |
| Load more (many) 1440/390 | 8.5 | Clean append, button well placed; no count of loaded/total |
| Search results with highlights | 9.0 | Highlight correct incl. İ/I/İstanbul/ISTANBUL, readable snippets, "Spoken" tag, time offset |
| Search no-hit | 8.5 | Helpful copy, clear empty block |
| Short-query hint | 7.5 | Message good, but stale results remain (bug 2) |
| Filtered empty | 8.5 | Clear message, consistent empty-state block |
| Empty state | 8.5 | Good copy and CTA; icon + dashed box is the common pattern but consistent with app |
| Error state | 8.5 | Clear title, recovery button, no leaked details |
| Unavailable (503) | 8.5 | Explains why without blame; no action needed |
| Rename inline | 8.5 | Focused field, helper text, Save/Cancel/automatic title; good |
| Rename validation error | 8.5 | Error with icon and text, not colour only, focus on field |
| Delete confirmation | 8.0 | Names the meeting, plain consequence, destructive button distinct; deduct for focus return (bug 1) |
| Account section | 9.0 | Two clear cards, danger card tinted; matches app styling |
| Account delete confirmation | 8.0 | Password + checkbox, clear copy; same focus-return bug (1) |

Only the 390 list (7.5) and the short-query hint (7.5) are below 8: fixes are bugs 3 and 2 above. Bug 1 is the one I would fix before merge.
