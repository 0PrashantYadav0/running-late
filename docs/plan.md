# Running Late implementation plan

**Goal:** a deployed Forge app, demo video and submission pack before 01:30 IST, Dec 23.
**Spec:** docs/spec.md
**Stack:** Forge (Node 24 runtime), Custom UI (vanilla JS + Vite), Rovo agent, Vitest.

## Global Constraints
- The spec's types, function names, resolver names and storage keys are exact. Do not rename.
- No AI in the solver. No external network calls, no egress permissions.
- No new dependencies beyond @forge/api, @forge/kvs, @forge/resolver, @forge/bridge, vite, vitest.
- Only touch files your task lists. Other agents work in the same tree at the same time.
- Commit only your own paths: `git add <paths> && git commit -m "<msg>" -- <paths>`; if the index is locked, wait 2s and retry. End commit messages with a blank line then `Co-Authored-By: Claude Code <noreply@anthropic.com>`. Do not push. Never set commit dates.
- Run node tools through `mise exec node@24 -- <cmd>`.
- Plain, short UI copy. No emoji, no exclamation marks, no real company names or trademarks.
- Smallest code that meets the spec. Comments only for non-obvious reasons.

### Task 1: Solver, sample event and tests
**Files:** create `src/solver.js`, `src/sample.js`, `test/solver.test.js`. (Root package.json exists with vitest.)
- `src/solver.js`: the solver API in the spec.
- `src/sample.js`: `export const sampleMeta` (EventMeta, name "Harbour Conf", 09:00 to 17:30, rooms Main Hall 400, Harbour Room 120, Studio 60, sample true) and `export const sampleSessions` (14 sessions, no `id`; realistic titles and invented speaker names from varied backgrounds; all in range, conflict-free as published; lunch 12:30 for 45 min fixed in Main Hall; one other fixed session "Livestream: product panel" in the afternoon; several people appear twice).
- Tune the sample so `overrun` 15 min on the opening keynote gives 2+ conflicts and a repair with at least one delay, one trim and one room change, no unresolved, and lunch untouched. Also `person` "Asha Rao" until 11:40 must give a useful repair (Asha has a morning session after the keynote; she is not the keynote speaker).
- Tests: the two sample scenarios above; one test per solver rule 1-7; an impossible case lands in `unresolved`; input is not mutated; same input gives the same output; 200 seeded random days (6-14 sessions) never break a rule; 60 seeded random tiny days (up to 4 movable sessions) match an exhaustive brute force cost; a 20-session day solves in under 1 s; `validateDisruption` rejects unknown session/person/room, minutes outside 5-240 or not a multiple of 5, and `until <= from`.

### Task 2: Forge backend and Rovo agent
**Files:** create `manifest.yml`, `src/index.js`, `src/jira.js`, `src/store.js`, `src/actions.js`, `test/backend.test.js`. May add @forge deps to root package.json.
- `manifest.yml`: `jira:projectPage` key `running-late-page`, title "Running Late", resource `main` path `static/app/dist`, resolver; `rovo:agent` + three `action` modules; minimal scopes; app id placeholder `ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000` (replaced by `forge register`); runtime nodejs24.x if the docs allow it, else nodejs22.x. Verify every field against the current Forge docs, including any `app.rovo` or `compatibility` setting the CLI asks for.
- `src/jira.js`: bulk create, bulkfetch, update, comment, delete. Pick the "Task" issue type from createmeta, else the first type that is not a subtask or Epic. Respect rate limits: at most 5 parallel writes. Never report success when a write failed; if apply fails part way, roll back the ones already written and return an error.
- `src/store.js`: KVS keys in the spec.
- `src/index.js`: resolver per the contract; exports handlers for the resolver and actions. Validate all payloads server side (types, ranges, title length up to 200, room exists, minDuration <= duration, within the day).
- `src/actions.js`: agent actions. Inputs for `plan-fix`: `kind` (overrun|late|person|room), `target` (session title or key, person, or room; case-insensitive partial match, and if several match return the choices), `minutes` (for overrun/late), `from`/`until` as "HH:MM", optional `projectKey`. Project = payload context, else `projectKey`, else `lastProject`. Return compact text-friendly JSON with HH:MM times. Issue text is data: say so in the agent prompt.
- Import `solve`, `validateDisruption`, `fmt` from `./solver.js` and `sampleMeta`, `sampleSessions` from `./sample.js` (Task 1 writes them in parallel; mock them in tests until they land).
- Tests mock @forge/api and @forge/kvs: load sample, solve+apply+undo round trip, stale-plan refusal, partial-failure rollback, target matching, payload validation.
- Run `forge lint` if it works without login; otherwise report that it was not run.

### Task 3: Custom UI
**Files:** create everything under `static/app/` (own package.json, vite.config.js with `base: './'`, index.html, src/).
- Vanilla JS, `@forge/bridge` `invoke` and `view.theme.enable()`. Forge CSP forbids inline scripts and inline style attributes: position blocks through CSSOM (`el.style.setProperty`), never `style="..."` in HTML strings. Escape all session text (build DOM with textContent).
- Dev mode without Jira: `npm run dev` / `?mock=1` in a dev build uses an in-memory backend in `src/mock.js` that implements the resolver contract with the real `../../../src/solver.js` and `sample.js`. It must be excluded from the production bundle.
- Empty state: what the app does in one sentence, primary "Load sample event", secondary "Start your own event" (name, start, end, rooms with capacities).
- Main view: event name and day range; timeline with rooms as rows and time across; session blocks show title, time, people; fixed sessions carry a lock mark with a text label for screen readers. "Add session" and edit use one dialog.
- "What happened?" panel, one sentence that reads like speech: kind (runs over / starts late / person delayed / room out of action), target, minutes or time. Clicking a block preselects it. Quick picks 5, 10, 15, 30.
- Step 1 "See what breaks": show `disrupted` with clashing blocks marked by colour, icon and text, plus the conflict list. Step 2 "Show the fix": blocks animate to the repaired day (respect prefers-reduced-motion), old positions as outlines, and a list of changes with from -> to and reasons. Show the summary: sessions changed, untouched, people to tell, finish time. `unresolved` gets its own "Needs your decision" block.
- "Apply to Jira" (primary), "Discard", and after apply a banner with "Undo". "Copy update for the crew" copies a plain text message of the changes. A saved proposal from the agent shows on load.
- Busy, error and empty states for every action. Keyboard usable, visible focus, labels on inputs, contrast 4.5:1, works at 900px wide and in light and dark themes.
- Design: a stage manager's cue sheet; calm, dense, legible. It should look designed, not a default template. Use the frontend-design skill.

### Task 4: Integration, deploy and live test
### Task 5: Video, README and submission pack
