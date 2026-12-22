# Running Late: spec

**One line:** when something slips at a live event, Running Late finds the smallest repair to the day's schedule, gives a reason for every change, and updates Jira in one click.

- Hackathon: Codegeist 2026. Category: Apps for Specialized Industries (live events). Bonus: Best Rovo agent.
- User: the producer running a conference or company event on the day.
- Judges install by link on a Jira demo site with Rovo. It must work with zero setup after "Load sample event".

## Rules the solver never breaks
1. A room holds one session at a time. A person is in one place at a time.
2. A `fixed` session (lunch, livestream) never moves, shortens or changes room.
3. No session starts earlier than its published start.
4. No session is cut below its `minDuration`.
5. A session only moves to a room whose `capacity >= attendees`.
6. Sessions that started before `now` are locked.
7. Nothing runs past `dayEnd`.
If a session cannot be placed under these rules it is left at its disrupted position and listed in `unresolved`. The app never hides it.

## Data types (exact; all times are integer minutes from midnight)
```js
Room       = { name: string, capacity: number }
EventMeta  = { name: string, dayStart: number, dayEnd: number, rooms: Room[], sample: boolean }
Session    = { id: string, title: string, start: number, duration: number, minDuration: number,
               room: string, people: string[], attendees: number, fixed: boolean }
             // id = Jira issue key once saved, e.g. "EVT-12"
Disruption =
  | { kind: 'overrun',     sessionId, minutes }        // session runs long: duration += minutes
  | { kind: 'late',        sessionId, minutes }        // session starts late: start += minutes
  | { kind: 'person',      person, until }             // person not available before `until`
  | { kind: 'room',        room, from, until }         // room unusable in [from, until)
Conflict   = { type: 'room'|'person'|'unavailable'|'closed'|'dayEnd', sessionIds: string[], text: string }
Change     = { id, title, from: {start,duration,room}, to: {start,duration,room}, reasons: string[] }
Plan       = {
  id: string,                    // added when the plan is saved; apply must name it
  disruption: Disruption,
  headline: string,              // "Opening keynote runs 15 min over"
  disrupted: Session[],          // the day if nobody reacts
  conflicts: Conflict[],         // clashes in `disrupted`
  sessions: Session[],           // the repaired day
  changes: Change[],             // original vs repaired, ordered by new start
  unresolved: { id, title, reason }[],
  summary: { changed: number, untouched: number, minutesTrimmed: number, peopleToTell: string[],
             finishBefore: number, finishAfter: number }
}
```
`peopleToTell` = sorted unique people on changed sessions.

## Solver API (`src/solver.js`, ES module, no imports, no Date, no randomness)
```js
export function solve(event /*EventMeta*/, sessions /*Session[]*/, disruption) // -> Plan
export function findConflicts(event, sessions, disruption /*or null*/)          // -> Conflict[]
export function validateDisruption(event, sessions, disruption) // -> null | string (human message)
export function fmt(minutes)                                     // 545 -> "09:05"
```
`now` = the disrupted session's original start for overrun/late, `from` for room, 0 for person.
The disrupted session itself is locked at its disrupted values. For `overrun`/`late` on a fixed session, it is allowed (the real world broke the rule) and stays locked.

Cost to minimise: `10 per changed session + 1 per minute of delay + 1.5 per minute trimmed + 15 per room change + 1000 per unresolved session`. The disrupted session's own forced change costs nothing.
Method: place locked and fixed sessions, then the rest in (start, id) order with a deterministic beam search (width 300) over 5-minute delays, 5-minute trims and allowed rooms. Input must not be mutated.

Reasons are plain sentences naming the actual cause, for example:
- "Asha Rao is on stage in Main Hall until 10:15."
- "Main Hall is in use until 10:15 (Opening keynote)."
- "Cut 5 min so Lunch still starts at 12:30."
- "Moved to Studio, which is free and seats 60 (45 expected)."
- "Asha Rao arrives at 11:40."

## Storage and Jira
- Each session is a Jira issue in the current project: summary = title, description (ADF) = "09:00-09:45 · Main Hall · Asha Rao", label `running-late` where the project allows labels, issue property `running-late` = Session without `id`/`title`.
- Forge KVS, per project id: `event:<projectId>` = `{ meta: EventMeta, keys: string[], sampleKeys?: string[] }`; `proposal:<projectId>` = Plan; `undo:<projectId>` = `{ sessions: Session[], headline }`; and `lastProject` = `{ id, key }` for the agent.
- Reads use `POST /rest/api/3/issue/bulkfetch` with the stored keys (search is eventually consistent). Deleted issues are skipped.
- All Jira calls run `asUser()`, so Jira permissions apply.
- Apply first re-reads Jira. If any changed session no longer matches `change.from`, it refuses: "The schedule changed since this plan was made. Run it again."
- Apply updates property and description, and comments the reasons on changed issues only. Undo restores them and comments too.

## Resolver contract (`invoke(name, payload)` from the page)
State = `{ event: EventMeta|null, sessions: Session[], proposal: Plan|null, undo: {headline}|null, notice?: string }`
| name | payload | returns |
|---|---|---|
| `getState` | none | State |
| `loadSample` | none | State |
| `createEvent` | `{ meta }` (no `sample`) | State |
| `removeEvent` | none | State. Deletes only the issues in `sampleKeys`; any other issue stays in Jira. If Jira forbids deleting them, the event is still removed and `notice` says how many issues stay |
| `saveSession` | `{ session }` (no id = create) | State |
| `solve` | `{ disruption }` | State with `proposal` set |
| `apply` | `{ planId }` | State. Refuses if the saved plan is a different one |
| `undo` | none | State |
| `discard` | none | State |
Every resolver returns `{ error: string }` on failure instead of throwing.

## Rovo agent
"Running Late" with actions `get-schedule` (GET), `plan-fix` (GET; proposes and saves the proposal), `apply-fix` (UPDATE; applies the saved proposal, named by the `planId` and `projectKey` from `plan-fix`). The model only picks inputs and explains; the solver decides. The agent must show the changes with reasons and ask before `apply-fix`. A proposal made in chat appears on the page.
