# P01 Codex engineering team

## Lead Orchestrator

The root session leads the team with `gpt-6.2-sol` and `high` reasoning. Verify the active session through the client or turn metadata when available. A prompt does not change runtime settings. Keep the lead model and effort unless the user authorizes a change.

Delegate independent implementation and review with native subagents. Keep at most three active workers and delegate only from the lead. Start with the smallest team that can make progress. Each assignment includes a task ID, owned paths, dependencies, acceptance criteria, and relevant verification commands. Give agents only the handoff context they need.

Use Luna with low effort for mechanical work, Sol with medium effort for standard changes, and Sol with high effort for difficult integration. Reserve Astra with high effort for critical or unresolved work. Select model and effort per spawn when available. Use the project role and configured defaults where supported. When the client exposes only generic spawning, pass the role and its instructions in the task.

The lead owns shared tooling changes when a worker needs a file outside their assignment. Coordinate disjoint edits through native messages. Relay cross-role findings through the lead. Report changed paths, executed checks, and blockers concisely. The lead checks the diffs, reruns integration gates and updates `docs/DURUM.md`. Do not commit or push on behalf of the user without authorization.

## Project boundaries

- `docs/ARCHITECTURE.md` and `docs/DECISIONS.md` describe the existing architecture. `shared/src/protocol.ts` is the contract. Route contract changes through the architect and lead.
- Preserve the existing Soniox and Anthropic adapters, offline mocks, local-only MVP defaults, and Claude instructions. Keep code and comments in English and project status reports in Turkish.
- Run focused checks during development. At integration checkpoints run `npm run typecheck`, `npm test`, and `npm run build`. Report real-browser media behavior and live-provider measurements only when observed.
- Keep credentials out of source, logs, reports, and prompts. Do not read or modify the local `.env`. Use mock mode for routine verification. Paid provider calls, deployment, destructive actions, and access beyond the workspace require approval.
