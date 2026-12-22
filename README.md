# Running Late

**When something slips at a live event, Running Late finds the smallest repair to the day's schedule, gives a reason for every change, and updates Jira in one click.**

Built for Codegeist 2026. Category: Apps for Specialized Industries (live events). Bonus: Best Rovo agent.

![The fix for a keynote running 15 minutes over](docs/screenshot.png)

## What it does
Each session of an event is a Jira issue with a time, room, speakers and expected attendance. When a session runs over, a speaker is delayed or a room goes out of action, the producer:

1. says what happened, on the page or to the Rovo agent
2. sees what breaks if nobody reacts
3. sees the smallest repair, with a reason for each change
4. applies it to Jira, or discards it. One press undoes it.

Nothing in Jira changes until someone applies the plan.

## How the repair works
The solver (`src/solver.js`) is plain JavaScript with no AI in it. It never breaks these rules:

- a room holds one session at a time, and a person is in one place at a time
- fixed sessions, such as lunch or a livestream, never move
- no session starts earlier than published, or gets cut below its minimum length
- a session only moves to a room with enough seats
- nothing runs past the end of the day

Within those rules it minimises changed sessions, delay, cut minutes and room moves, using a deterministic beam search. The tests check it against an exhaustive search on small days and against the rules on random larger ones. If a session can't be placed, the app says so instead of hiding it.

The Rovo agent picks the inputs and explains the result. The solver decides, and the agent asks before it applies anything.

## Install and try it
1. Open the installation link and choose a Jira site where you are an admin.
2. Open any Jira project (space), then **Running Late** in its navigation. If it isn't visible, look under **More** or **Apps**.
3. Choose **Load sample event**. This creates 14 issues in that project.
4. Keep **Opening keynote runs over by 15 min**, then choose **See what breaks**, **Show the fix**, **Apply to Jira** and **Undo**.
5. Choose **Ask the Running Late agent**. Rovo Chat opens and asks: "Asha Rao is delayed until 11:40. How do we fix the day?" Reply "Yes, apply it", then choose **Confirm selected**.
6. **Remove event** deletes the sample issues again.

## Privacy
The app makes no external network calls. Data stays in Jira and Forge storage. Jira reads and writes run as the signed-in user, so Jira permissions apply. See [PRIVACY.md](PRIVACY.md).

## Development
Needs Node 24 and the Forge CLI.

```sh
npm ci && npm --prefix static/app ci
npm test
npm run build
forge register && forge deploy && forge install
```

To try the page without Jira: `npm --prefix static/app run dev`, then open `/?mock=1`.

| Path | What it is |
|---|---|
| `src/solver.js` | The schedule repair |
| `src/store.js`, `src/jira.js` | Event state, Jira reads and writes, apply and undo |
| `src/index.js`, `src/actions.js` | Page resolvers and Rovo agent actions |
| `static/app/` | The page |
| `docs/spec.md` | Data types, rules and contracts |

## Licence
MIT. The bundled National Park font is under the SIL Open Font License.
