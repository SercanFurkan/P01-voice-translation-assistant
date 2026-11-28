# Minuvo Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-page UI with the Minuvo website (landing, sign up, log in, protected app) on top of the kept audio/net/state engine.

**Architecture:** React Router v7 routes. An `AuthProvider` (mock now, REST later) guards `/app/*`. A `MeetingProvider` mounted in the `/app` layout owns `useMeeting`, so route changes never tear down capture or the socket. Screens are new; `frontend/src/audio`, `net`, `state` stay and change only where a task says so.

**Tech Stack:** React 19, TypeScript, Vite 8, Vitest + happy-dom + Testing Library, react-router 7, gsap 3 (ScrollTrigger), Playwright (tests workspace, system Chrome, headless).

**Spec:** `docs/superpowers/specs/2026-11-29-minuvo-frontend-design.md` (read it first; sections are cited as §N).

## Global Constraints

- Code, names, comments in English. UI copy in English, sentence case, no em dashes anywhere in shipped copy.
- No backend changes (`backend/`, `speech/`, `shared/` are read-only).
- Style lock `.tastemaker/style-lock.md` is binding: text #fcefe6, bg #0e0906, surface #19130f, primary #aa6323, on-primary #ffffff, secondary #3e2818, accent #2cb69e, border #251f1b; Epilogue headings, Nunito body; dark only. No new color pairing without re-running the tastemaker contrast check.
- Live transcript surface: near-opaque (panel alpha ≥ 0.85, blur ≤ 8px); other glass panels may use blur 16–24px.
- Every new dependency gets one line in `docs/DECISIONS.md` (only Task 1 adds dependencies).
- Motion respects `prefers-reduced-motion: reduce` (static version, same content). No `transition: all`.
- Each task ends with `npm test`, `npm run typecheck` green and a small commit. Never `git push`.
- Never open a visible browser. Screenshots are headless (Task 11).

## Review Focus

1. Page reload or pasted link on a live meeting URL → "This meeting is no longer live" state, never a blank page (Task 4).
2. Sign up with ` Ana@Example.com ` then log in with `ana@example.com` → same account (emails trimmed and lower-cased) (Task 2).
3. `npm run build:prod` with mock auth requested → build fails with a clear message (Task 2).
4. Mic or tab permission denied on `/app/new` → stays on `/app/new` with a readable error, URL unchanged (Task 8).
5. `localStorage` unavailable (private mode, blocked storage) → mock sign up shows "Accounts can't be saved in this browser" instead of throwing (Task 2).

---

### Task 1: Foundation (owner: frontend-core)

Clear the old UI, move engine-shared modules, add dependencies, tokens and route skeleton.

**Files:**
- Delete: `frontend/src/ui/**`, `frontend/src/App.tsx`, tests `app.test.tsx`, `end-notes.test.tsx`, `setup-panel.test.tsx`, `status-banners.test.tsx`, `theme.test.tsx`, `transcript-view.test.tsx`, `use-dock-height.test.tsx`
- Move: `ui/messages.ts` → `src/copy/messages.ts`, `ui/copy.ts` → `src/copy/copy.ts`, `ui/settings.ts` → `src/state/settings.ts` (update imports in `state/use-meeting.ts`, `test/browser-settings.test.ts`); all strings rewritten in English
- Create: `src/styles/tokens.css`, `src/styles/base.css`, `src/router.tsx`, `src/pages/*.tsx` placeholders, `src/main.tsx` (rewrite)
- Modify: `frontend/package.json`, `docs/DECISIONS.md`
- Test: `test/messages.test.ts`, `test/router.test.tsx`

**Interfaces:**
- Produces: `createAppRouter(opts: { services: MeetingServices }): Router` (Task 2 adds `auth: AuthService` to `opts`) in `src/router.tsx` with routes `/`, `/signup`, `/login`, `/app` (layout), `/app/new`, `/app/meeting/:sessionId`, `*`. Pages export default components named `LandingPage`, `SignupPage`, `LoginPage`, `AppHomePage`, `SetupPage`, `MeetingPage`, `NotFoundPage`.
- Tokens: CSS custom properties `--color-text|bg|surface|primary|on-primary|secondary|accent|border`, `--font-heading`, `--font-body`, spacing `--space-1..12` (4px scale), radii `--radius-sm|md|lg`, `--glass-blur`, `--glass-bg`, `--glass-border`.

- [ ] Step 1: Write `test/messages.test.ts`: `describeError({code:'MIC_PERMISSION_DENIED',...}).title` is English and contains no `—`; every string in `copy` matches `/^[^—]*$/`.
- [ ] Step 2: Write `test/router.test.tsx`: rendering `/does-not-exist` shows text "Page not found"; `/` renders `LandingPage` placeholder heading.
- [ ] Step 3: Run `npm test -w frontend` → both fail.
- [ ] Step 4: Delete/move files as listed, translate copy, add deps `react-router@^7`, `gsap@^3`, `@fontsource-variable/epilogue`, `@fontsource-variable/nunito`; remove geist/literata; one DECISIONS line each; write tokens from the style lock; router skeleton.
- [ ] Step 5: `npm test`, `npm run typecheck`, `npm run build` → green.
- [ ] Step 6: Commit `feat(frontend): Minuvo foundation, router skeleton and tokens`.

### Task 2: Accounts and auth mode (owner: frontend-core)

**Files:**
- Create: `src/auth/auth-service.ts`, `src/auth/mock-auth.ts`, `src/auth/api-auth.ts`, `src/auth/auth-context.tsx`, `src/auth/require-auth.tsx`, `src/auth/auth-mode.ts`
- Modify: `frontend/vite.config.ts`, `frontend/package.json` scripts, root `package.json` scripts (`build` → demo mode, add `build:prod`)
- Test: `test/mock-auth.test.ts`, `test/require-auth.test.tsx`, `test/auth-mode.test.ts`

**Interfaces:**
- `interface User { id: string; name: string; email: string }`
- `interface AuthService { me(): Promise<User | null>; signup(i: { name: string; email: string; password: string }): Promise<User>; login(i: { email: string; password: string }): Promise<User>; logout(): Promise<void> }`
- `class AuthError extends Error { code: 'EMAIL_TAKEN' | 'INVALID_CREDENTIALS' | 'INVALID_INPUT' | 'STORAGE_UNAVAILABLE' | 'NETWORK' }`
- `class MockAuthService implements AuthService` (ctor `{ storage?: Storage | null; crypto?: Crypto }`), keys `minuvo.accounts.v1`, `minuvo.session.v1`; password = SHA-256(salt + password), random 16-byte salt per account.
- `class ApiAuthService implements AuthService` calling §8 contract (`/api/auth/signup|login|logout|me`, `credentials: 'include'`).
- `resolveAuthMode(env: { mode: string; VITE_AUTH_MODE?: string; VITE_ALLOW_MOCK_AUTH?: string }): 'mock' | 'api'` throws `Error('Mock auth is not allowed in a production build')` when mode is `production` and result would be mock without allow flag. Vite modes: `development` (default mock), `demo` (mock allowed), `production` (api).
- `AuthProvider`, `useAuth(): { user: User | null; status: 'loading' | 'ready'; signup; login; logout; mode: 'mock' | 'api' }`, `<RequireAuth>` redirects to `/login?next=<encoded path+search>`.

- [ ] Step 1: Tests in `mock-auth.test.ts`: signup then `me()` returns user; duplicate email (case/space-insensitive, Review Focus 2) → `EMAIL_TAKEN`; wrong password → `INVALID_CREDENTIALS` with message "Email or password is incorrect"; password `"short"` → `INVALID_INPUT`; storage `null` → `STORAGE_UNAVAILABLE` (Review Focus 5); stored record never contains the plain password.
- [ ] Step 2: `require-auth.test.tsx`: logged-out visit to `/app/meeting/abc?x=1` lands on `/login?next=%2Fapp%2Fmeeting%2Fabc%3Fx%3D1`; logged-in user visiting `/login` is sent to `/app`.
- [ ] Step 3: `auth-mode.test.ts`: `{mode:'production', VITE_AUTH_MODE:'mock'}` throws (Review Focus 3); `{mode:'demo'}` → mock; `{mode:'development'}` → mock; `{mode:'production'}` → api.
- [ ] Step 4: Run → fail. Implement. Call `resolveAuthMode` in `vite.config.ts` so `build:prod` fails at build time. Root `build` = `npm run build -w frontend -- --mode demo`; `build:prod` = `--mode production`.
- [ ] Step 5: `npm test`, `npm run typecheck`, `npm run build` green; `npm run build:prod` succeeds with api mode.
- [ ] Step 6: Commit `feat(frontend): auth service, mock accounts, route guard and build guard`.

### Task 3: Auth contract and backend issue draft (owner: architect)

Parallel with Tasks 1–2. Docs only.

**Files:** Modify `docs/ARCHITECTURE.md` (§6.2 "no auth in the MVP" note → pointer; new §13 "Accounts (planned)"); Create `docs/issues/auth-backend.md`.

- [ ] Step 1: Write §13 with the four endpoints, bodies, status codes and error codes exactly as spec §8, cookie: `HttpOnly; SameSite=Lax; Path=/`, plus the later ownership item for `/api/sessions/*` and `/ws`.
- [ ] Step 2: Write the issue draft (title, why, endpoints, acceptance criteria, out of scope) in English. Not posted.
- [ ] Step 3: Commit `docs: planned accounts contract and backend issue draft`.

### Task 4: Meeting provider and routing lifecycle (owner: frontend-core)

**Files:**
- Create: `src/meeting/meeting-context.tsx`, `src/meeting/use-leave-guard.ts`, `src/meeting/use-session-route.ts`
- Modify: `src/state/use-meeting.ts` (add `loadEnded(sessionId: SessionId): Promise<'ended' | 'live-elsewhere' | 'not-found'>` using existing `local/session-info` and `local/notes-polled` actions)
- Test: `test/meeting-provider.test.tsx`, `test/use-meeting-load.test.ts`

**Interfaces:**
- `MeetingProvider({ services, children })`, `useMeetingContext(): Meeting` (throws outside provider). Mounted inside the `/app` layout route.
- `useSessionRoute()`: when `state.phase` becomes `live` and URL is `/app/new`, `navigate('/app/meeting/' + sessionId, { replace: true })`.
- `useLeaveGuard(): { blocked: boolean; confirm(): void; cancel(): void }` built on react-router `useBlocker`, active while phase ∈ `live | starting | ending`. Confirm calls `meeting.stop()` then proceeds.

- [ ] Step 1: Tests: navigating from `/app/meeting/s1` to `/app` while live keeps the same fake `SessionClient` open; clicking a nav link while live shows dialog "End the meeting?" and Cancel keeps the route; Confirm calls `stop()`; URL stays `/app/new` during `starting` and becomes `/app/meeting/<id>` after `session.started`.
- [ ] Step 2: `use-meeting-load.test.ts`: `loadEnded` with session state `ended` fills notes and downloads; state `active`/`detached` → `'live-elsewhere'` (Review Focus 1); API 404 → `'not-found'`.
- [ ] Step 3: Run → fail. Implement. Step 4: green. Step 5: Commit `feat(frontend): meeting provider, leave guard and ended-session loading`.

### Task 5: Shared UI kit (owner: frontend-core)

**Files:** Create `src/components/` `Button.tsx`, `GlassPanel.tsx`, `TextField.tsx`, `Logo.tsx` (two overlapping rings, amber #e0914e / jade #2cb69e, as `design/directions/minuvo-directions.png` direction C), `Dialog.tsx` (native `<dialog>`), `StatusChip.tsx`, `Icon.tsx` (one Iconify-sourced set, inline SVG), `Toast.tsx`. Test `test/components.test.tsx`.

**Interfaces:** `Button({ variant: 'primary' | 'secondary' | 'ghost'; size?: 'md' | 'lg'; loading?: boolean })`, `GlassPanel({ strength: 'strong' | 'readable'; as?: ElementType })` (`readable` = live transcript rules from Global Constraints), `TextField({ label; error?; type; autoComplete })` with label/id wiring and `aria-describedby` for errors.

- [ ] Step 1: Tests: TextField error is announced via `aria-describedby`; Button `loading` sets `aria-busy` and keeps the label; Dialog traps focus and Escape cancels.
- [ ] Step 2: Fail → implement → green. Step 3: Commit `feat(frontend): Minuvo UI kit`.

### Task 6: Sign up, log in, not found (owner: frontend-pages)

Depends on Tasks 2 and 5.

**Files:** `src/pages/SignupPage.tsx`, `LoginPage.tsx`, `NotFoundPage.tsx`, `src/pages/auth-layout.tsx`; Test `test/auth-pages.test.tsx`.

- [ ] Step 1: Tests: empty submit shows inline errors per field and focuses the first; `EMAIL_TAKEN` shows "An account with this email already exists" with a link to log in; successful login goes to `next` when it starts with `/app`, else `/app` (reject `next=https://evil.example`); mock mode shows a "Demo accounts" badge.
- [ ] Step 2: Fail → implement (glass card centered, Logo, password show/hide, `autocomplete` values) → green. Step 3: Commit.

### Task 7: App shell and home (owner: frontend-app)

Depends on Tasks 4 and 5.

**Files:** `src/pages/app-layout.tsx` (top bar: Logo → `/app`, user menu with name and Log out, `<Outlet>`), `src/pages/AppHomePage.tsx`; Test `test/app-shell.test.tsx`.

- [ ] Step 1: Tests: greeting uses the user's first name; "New meeting" links to `/app/new`; past meetings area shows the empty state "Your past meetings will show up here" (no fake rows); Log out while live opens the leave dialog.
- [ ] Step 2: Fail → implement → green. Step 3: Commit.

### Task 8: Meeting setup (owner: frontend-app)

**Files:** `src/pages/SetupPage.tsx`, `src/meeting/setup-form.tsx`; Test `test/setup-page.test.tsx`.

Uses `config` from `useMeetingContext()`, `loadSettings/saveSettings` from `state/settings.ts`, existing notes-language rule. Keeps: swap languages, bidirectional, mic/tab choices with permission explanations, notes language, browser-support warnings.

- [ ] Step 1: Tests: defaults Turkish ⇄ English; Start calls `meeting.start(values)` once; capture rejects with mic denied → error visible, path still `/app/new` (Review Focus 4); config load failure shows retry that calls `reloadConfig`.
- [ ] Step 2: Fail → implement → green. Step 3: Commit.

### Task 9: Live meeting screen (owner: frontend-app)

**Files:** `src/pages/MeetingPage.tsx` (switches live vs ended vs not-live vs not-found), `src/meeting/live/TranscriptStream.tsx`, `LiveControls.tsx`, `LiveNotesPanel.tsx`, `StatusBar.tsx`, `Notices.tsx`; Test `test/live-meeting.test.tsx`.

Behaviour kept from the engine: partial line, translation draft (greyed), failed translation with retry, audio gaps, reshare tab, mic mute, headphones notice, live notes health, `lastPipelineMs`. Auto-follow: stick to bottom unless the user scrolled more than 48px up; then show "Jump to latest".

- [ ] Step 1: Tests: final segment renders original and translation in order; failed translation shows "Translation unavailable" + Retry calling `retryTranslation(id)`; scrolling up shows Jump to latest; Stop calls `stop()`; opening the route with no in-memory session calls `loadEnded` and shows "This meeting is no longer live" for `'live-elsewhere'`, "Meeting not found" for `'not-found'`.
- [ ] Step 2: Fail → implement with `GlassPanel strength="readable"` for the transcript → green. Step 3: Commit.

### Task 10: Ended view and notes (owner: frontend-app)

**Files:** `src/meeting/ended/NotesDocument.tsx`, `NotesLanguageSwitch.tsx`, `Downloads.tsx`, `EndedView.tsx`; Test `test/ended-view.test.tsx`.

- [ ] Step 1: Tests: ready notes show summary, highlights, decisions, action items (who/what/when, missing owner shown as "Unassigned"), open questions; pending shows a skeleton with "Writing your notes"; failed shows retry calling `regenerateNotes()`; language switch calls `requestNotesLanguage(code)` for a not-yet-ready variant; download links use `state.downloads` URLs.
- [ ] Step 2: Fail → implement → green. Step 3: Commit.

### Task 11: Landing page (owner: frontend-landing)

Parallel with Tasks 6–10 after Tasks 1 and 5.

**Files:** `src/pages/LandingPage.tsx`, `src/landing/sections/{Hero,Problem,Solution,HowItWorks,NotesBeat,Close,Footer}.tsx`, `src/landing/use-scroll-story.ts` (GSAP + ScrollTrigger, created in `useLayoutEffect`, `gsap.context` cleanup, `gsap.matchMedia` for reduced motion); Test `test/landing.test.tsx`.

Copy fixed by the spec: hero headline "Speak Turkish. Read English. Leave with the decisions.", problem line "Half the room missed what was decided.", close headline "Your next meeting, written down.", CTA "Create your account". Beats and visuals per spec §6. Sample transcript lines may reuse "Taslağı cuma günü gözden geçirelim." / "Let's review the draft on Friday." and "Bütçeyi Selin onaylayacak." / "Selin will approve the budget.".

- [ ] Step 1: Tests: all six beats render their headings; Sign up / Log in links go to `/signup` and `/login`; with `matchMedia('(prefers-reduced-motion: reduce)')` true no ScrollTrigger is created and all content is visible; unmount kills all ScrollTriggers.
- [ ] Step 2: Fail → implement → green. Step 3: Commit.

### Task 12: E2E flow and screenshots (owner: qa)

After Tasks 1–11.

**Files:** Delete `tests/e2e/explore.e2e.ts`; Create `tests/e2e/flow.e2e.ts`, `tests/e2e/shots.e2e.ts`, `tests/e2e/harness.ts` (spawn backend with `MOCK_MODE=true` on a free port; Windows-safe: `shell: process.platform === 'win32'` for npm, kill the process tree on exit); add scripts `e2e` and `shots` in `tests/package.json`.

- [ ] Step 1: `flow.e2e.ts` (headless system Chrome, fake media flags): sign up → lands on `/app` → New meeting → Start → caption text appears within 5 s → Stop → notes "Summary" visible → transcript .md download 200 → Log out → `/app` redirects to `/login`. Plus reload on live URL shows "no longer live".
- [ ] Step 2: `shots.e2e.ts` saves PNGs for every route and state (landing top + each beat, signup, login, home, setup, live, ended, not found) at 390×844 and 1440×900 to `design/review/<screen>-<width>.png`.
- [ ] Step 3: Run `npm run e2e -w tests` and `npm run shots -w tests` → green, no console errors. Commit.

### Task 13: Design review loop (owner: lead)

- [ ] Run `designer-skills:critique-screen` on each screenshot pair; any screen < 8/10 goes back to its task owner as a fix task with the ranked findings; re-shoot and re-score until all ≥ 8/10.
- [ ] Run tastemaker scans: `anti_slop_scan.py`, `audit_motion.py`, `check_component_coherence.py` on `frontend/src`; HIGH findings fixed.

### Task 14: Code review, README, wrap-up (owner: code-reviewer, then lead)

- [ ] code-reviewer (opus) reviews the branch diff against the spec and CLAUDE.md (security of mock auth guard, open redirect on `next`, no secrets, engine untouched except Task 4). Critical/major findings go back to owners.
- [ ] README: new run steps (`npm run dev`, demo with `npm start`, `build:prod` needs the backend auth API), demo accounts note.
- [ ] Full `npm test`, `npm run typecheck`, `npm run build`, e2e green. Commit.
