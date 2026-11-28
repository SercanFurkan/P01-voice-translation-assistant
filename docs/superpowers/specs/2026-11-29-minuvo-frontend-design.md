# Minuvo frontend redesign: design

Date: 2026-11-29 · Branch: `yeni-tasarim` · Status: approved by the user 2026-11-29

## 1. Intent and why

The product (real-time Turkish ⇄ English meeting transcription, translation and meeting notes) works end to end, but its
interface is a single-page tool. The user wants it to become a real website named **Minuvo (AI Meeting Assistant)**:
a scroll-driven landing page, sign up and log in, and the meeting tool behind the login. It will first be demonstrated
live to a teacher (sign up and log in in front of them), runs locally for now, and goes online later.

## 2. Goals, non-goals, anti-goals

Goals
- New multi-page site, built from scratch visually, in English, direction C "Ember Glass" (glass panels over warm amber/jade light).
- Landing page whose content changes as you scroll (six beats, section 6).
- Sign up, log in, log out, protected app pages, working end to end locally without backend changes.
- All existing MVP features keep working inside the new app: language choice, mic + meeting-tab audio, live transcript,
  live translation, live notes draft, end-of-meeting notes (summary, decisions, action items), downloads.

Non-goals (this round)
- Any backend change. Real accounts on the server are a separate issue for the backend team (section 8).
- Past meetings list, pricing page, FAQ, light theme, TTS, speaker diarization.

Anti-goals (a failure even if it technically works)
- Glass that hurts readability of live subtitles.
- Generic AI-template look (purple gradients, hero → 3 cards → CTA, invented metrics or fake testimonials, em dashes in copy).
- A mock login that could silently ship to production.
- Regressing the proven audio/WebSocket path (latency target ≤ 3 s).

## 3. Constraints

- `CLAUDE.md` binds: code and comments in English, every module tested, small commits, no `git push`, new dependency → one
  line in `docs/DECISIONS.md`, do not change backend code, frontend work starts from the `tastemaker` style lock, UI is checked
  with headless Playwright screenshots at 390 px and 1440 px, each screen scored with `designer-skills:critique-screen` and
  fixed until ≥ 8/10, never open visible browser tabs.
- The WebSocket/REST contract in `docs/ARCHITECTURE.md` §6 and §12 is fixed. Types come from `@p01/shared`.
- Style is locked in `.tastemaker/style-lock.md`: warm dark palette (text #fcefe6, bg #0e0906, surface #19130f,
  primary #aa6323, accent #2cb69e, border #251f1b), Epilogue headings + Nunito body, dark only.
- Stack stays React 19 + Vite + TypeScript + Vitest (happy-dom).

## 4. Approaches considered

Accounts
- **A. Auth contract + in-browser mock service (chosen).** Frontend talks to one `AuthService` interface. A mock
  implementation stores accounts in the browser for now; the real implementation calls the `/api/auth/*` contract below once
  the backend team builds it. Zero backend change, demo works end to end. Trade-off: mock accounts live in one browser and are
  not secure.
- B. Small real auth in the backend now. Rejected: user wants the backend untouched; the backend team will do it via an issue.
- C. Third-party auth (Supabase, Clerk). Rejected: external accounts and keys, and it would decide the backend team's design for them.

Existing frontend code
- **Keep the proven engine, rebuild everything visible (chosen).** Keep `frontend/src/audio/`, `frontend/src/net/`,
  `frontend/src/state/` and their tests. Change them only where the new screens need it (for example a missing hook output or a
  bug found on the way); every such change gets a test. Delete `frontend/src/ui/`, `App.tsx` and the UI tests and rebuild.
- Rewrite everything. Rejected: slower, and it re-opens solved problems (AudioWorklet capture, reconnect/resume, notes polling).

## 5. Pages and routes

| Route | Screen | Type | Access |
|---|---|---|---|
| `/` | Landing (scroll story) | marketing narrative | public |
| `/signup` | Create account: name, email, password | transactional form | public, logged-in users go to `/app` |
| `/login` | Log in: email, password | transactional form | public, logged-in users go to `/app` |
| `/app` | Home: greeting, "New meeting" action, empty state for past meetings (coming later) | app shell | protected |
| `/app/new` | Meeting setup: spoken language, translation language, audio sources, notes language | transactional form | protected |
| `/app/meeting/:sessionId` | Live meeting, then the ended view with notes and downloads | app shell / data view | protected |

- Protected routes redirect to `/login?next=<path>` when there is no user; after login the user lands on `next`.
- Shared app shell for `/app/*`: top bar with the Minuvo mark, user menu (name, log out). No sidebar.
- Unknown routes show a simple not-found page with a link home.

## 6. Landing page (approved beat order)

1. Hook: "Speak Turkish. Read English. Leave with the decisions." Glass caption card on the right whose lines type in by themselves. Sign up (primary) and Log in.
2. Problem: page darkens, overlapping Turkish/English speech bubbles: "Half the room missed what was decided."
3. Solution (pinned): on scroll the bubbles line up inside the glass card, original first, translation under it. A small "≤ 3 s" label.
4. How it works: three steps in a horizontal strip (choose languages, share the meeting tab, read live), each with a small UI visual, not prose.
5. Notes: transcript lines fade out, note cards appear (Summary, Decisions, Action items with who/what/when, Download .md).
6. Close: "Your next meeting, written down." Create your account. Plain footer.

Motion: GSAP + ScrollTrigger for beats 3 and 5 and the hero sequence. `prefers-reduced-motion` gets a static version with
the same content. No fake numbers, logos or testimonials; every visual shows something the product really does.

## 7. App screens

- Setup (`/app/new`): one glass panel, defaults Turkish ⇄ English, swap button, audio source choice with permission
  explanations (mic, meeting tab), notes language choice (existing notes-language rule), one primary "Start meeting".
- Live: transcript is the focus. Each segment shows the original and its translation under it (two columns on wide screens).
  The transcript sits on a near-opaque surface (lighter blur, higher opacity than elsewhere) so subtitles stay readable.
  Controls: mute mic, pause/resume if supported by the engine, stop. Status (connection, STT, translation) as quiet chips.
  Live notes draft in a collapsible side panel (bottom sheet on mobile). Auto-follow keeps the newest line visible and
  stops when the user scrolls up, with a "Jump to latest" button.
- Ended: notes document (summary, highlights, decisions, action items as who/what/when, open questions), language switch
  for notes variants, retry on failure, downloads (transcript .md/.txt, notes .md).
- All app screens design populated, loading, empty, error, disabled and focus states. Errors come from existing
  `messages.ts` codes, rewritten in English.

## 8. Accounts

`AuthService` interface (frontend): `signup({name,email,password})`, `login({email,password})`, `logout()`, `me()`.

Mock implementation (local development and the demo)
- Accounts stored in `localStorage`; password stored as a salted SHA-256 hash via Web Crypto (still only a demo, not security).
- Validation: name required, valid email, password ≥ 8 characters, duplicate email rejected, wrong password rejected with a generic message.
- Selected by `VITE_AUTH_MODE=mock`. A production build (`vite build` with mode `production`) fails if the mode is `mock`,
  unless `VITE_ALLOW_MOCK_AUTH=true` is set explicitly for a demo build. Mock mode shows a small "Demo accounts" badge.

Contract for the backend team (to be written into `docs/ARCHITECTURE.md` and a GitHub issue; implemented later by them)
- `POST /api/auth/signup` `{name,email,password}` → 201 `{user:{id,name,email}}` + HttpOnly session cookie; 409 `EMAIL_TAKEN`; 400 `INVALID_MESSAGE`.
- `POST /api/auth/login` `{email,password}` → 200 `{user}` + cookie; 401 `INVALID_CREDENTIALS`.
- `POST /api/auth/logout` → 204, clears the cookie.
- `GET /api/auth/me` → 200 `{user}` or 401.
- Later (same issue, separate item): sessions belong to the user who started them; `/api/sessions/*` and `/ws` reject other users.
Opening the issue on GitHub happens only after the user approves its text.

## 9. Testing and verification

- Keep and run the existing `audio/`, `net/`, `state/` tests unchanged unless a fix is needed.
- New unit/component tests: auth service (mock), route guard, forms (validation and errors), app screens' states, landing
  reduced-motion fallback.
- Headless Playwright screenshots at 390 px and 1440 px for every screen; `critique-screen` score ≥ 8/10 each.
- Existing `tests/e2e/explore.e2e.ts` targets the old UI and will be replaced by a new e2e for: sign up → log in → setup →
  live (mock mode) → end → notes → download → log out. Windows-safe process spawning.
- Done = `npm test`, `npm run typecheck`, `npm run build` green, e2e green, critique ≥ 8/10, code review clean.

## 10. New dependencies (each gets a line in DECISIONS.md)

- `react-router` for routes and guards.
- `gsap` (with ScrollTrigger) for the landing scroll story.
- Fonts via `@fontsource-variable/epilogue` and `@fontsource-variable/nunito` (self-hosted, like the current fonts).

## 11. Decisions made after the builder check (lead's calls, user may override)

Meeting lifecycle and routing
- `useMeeting` lives in a provider above the router (in the `/app` shell), so moving between routes does not tear down capture or the socket.
- During `starting` the URL stays `/app/new`; it switches to `/app/meeting/:sessionId` only after `session.started`.
- Leaving a live meeting in-app (logo, back button, nav, Log out) shows a confirm dialog: "End the meeting?". Confirm sends `session.end` (and then logs out if that was the action); cancel stays. The existing `beforeunload` guard stays for closing the tab.
- After a reload or from a pasted link, a **live** meeting is not resumed (unchanged MVP behaviour: the resume token is in memory and capture needs a click). The route shows "This meeting is no longer live" with its notes/downloads if available, otherwise a link to `/app`.
- An **ended** meeting opened by URL is hydrated from REST (`getSession`, `getNotes`): notes, language variants and downloads, no on-screen transcript. Unknown id → not-found state. This is a small engine addition with tests.

Auth mode and how the demo runs
- `VITE_AUTH_MODE` = `mock` | `api`. In `vite dev`, unset means `mock`.
- Builds use Vite modes, no new env files: `npm run build` and `npm start` (the demo path: one server on the backend port) build in a `demo` mode where mock is allowed and the "Demo accounts" badge shows. A separate `build:prod` builds with `api` and fails if mock is requested. The production guard lives in `vite.config.ts`.
- The teacher demo runs with `npm start` (production-like, single server). README gets the steps.

Ownership and outputs
- This plan covers all of it, split by owner: frontend developer(s) own `frontend/`; QA owns `tests/` (new e2e, Windows-safe spawn); architect owns the auth contract text in `docs/ARCHITECTURE.md` (§6.2 updated from "no auth in the MVP"); lead owns `docs/DECISIONS.md` lines and the issue draft.
- The issue text is drafted as `docs/issues/auth-backend.md`; it is posted to GitHub only after the user approves it.
- Kept engine behaviours stay: bidirectional toggle, all supported languages, retry, reshare, headphones notice, audio gaps, live-notes health. `messages.ts`, `copy.ts`, `settings.ts` move out of `ui/` (the engine imports them) and their text becomes English.

## 12. Left to the builder

Component breakdown and file names under `frontend/src/` (outside the kept engine folders), exact copy below the hero
headline, icon set (one set, consistent), spacing tokens, the exact scroll choreography inside each beat, and how the logo
mark is drawn (two overlapping rings, amber and jade, as in the direction mockup).

## 13. Landing revision (user request, 2026-11-29)

Replaces the beat list in §6. Reference: the motion language of https://rbp-genai-template.vercel.app/ (studied only; its code and
assets are "All rights reserved" and are not copied). Not going online for now; first audience is a teacher demo.

1. Hero: full-bleed WebGL flowing light (own shader, amber and jade on the ember background), centred headline
   "Speak Turkish. Read English. Leave with the decisions.", Sign up / Log in. The laptop's lid edge peeks in at the bottom.
2. Laptop (pinned): a laptop drawn in code with three.js (no downloaded model), a giant "Minuvo" wordmark behind it.
   On scroll it rises, the lid opens and the camera moves toward the screen; the screen plays the live caption demo
   (Turkish line, English line under it). Ends by handing over to a crisp DOM caption card. "Half the room missed what was
   decided." appears as the lead-in line.
3. Features (pinned): left, a heading and four items (Live transcript, Instant translation, Decisions and action items,
   Notes you can download); the active item follows scroll; right, a tilted glass card (CSS 3D) shows that item's real UI.
4. Close: "Your next meeting, written down." Create your account. Footer.
No fake customer logos, no light-speed streaks. WebGL missing or reduced motion → static version with the same content.
