# Devpost submission: copy and paste

**Project name:** Running Late

**Tagline:** When a live event slips, get the smallest fix to the day's schedule, with a reason for every change, straight into Jira.

**Category:** Apps for Specialized Industries
**Bonus prize:** Best Rovo agent
**Built with:** Atlassian Forge, Jira, Rovo, JavaScript, Custom UI, Vite, Vitest

## About the project

### Inspiration
Live events run on a run sheet, and the run sheet is wrong by 10:00. The keynote runs over, the next talk needs that stage, the speaker is due in a second room, and lunch has a fixed time. Someone has to work out what to change, in their head, while people wait. Jira can hold the schedule, but it can't repair it.

### What it does
Running Late is for producers of conferences and company events. Each session is a Jira issue with a time, a room, speakers and expected attendance.

When something slips, the producer says what happened: a session runs over or starts late, a person is delayed, or a room is out of action. The app shows what breaks if nobody reacts, then the smallest repair. Every change comes with its reason, such as "Moved to Studio, which is free and seats 60 (45 expected)."

Nothing in Jira changes until the producer applies the plan. Then only the affected issues are updated, each with a comment saying why. One press undoes it. A ready-made message tells the crew what changed.

The same thing works in chat through the Running Late Rovo agent: "Asha Rao is delayed until 11:40. How do we fix the day?"

### How we built it
It is a Forge app with a Jira project page (Custom UI), a Rovo agent with three actions, and Forge storage. It makes no external network calls, and Forge reports it as eligible for Runs on Atlassian.

The schedule comes from a solver, not from AI. It never puts a person in two places, double-books a room, moves a fixed session, starts anything early, or picks a room with too few seats. Within those rules it looks for the plan with the fewest changes and the least delay. Automated tests compare it with an exhaustive search on small days, and check the rules on hundreds of random ones.

The Rovo agent turns plain language into inputs, explains the result, and asks before applying. It must name the exact plan the person saw, so it can't apply a different one.

### Challenges we ran into
- Jira projects differ more than we expected. On the demo site, some projects don't allow labels on new issues, and one doesn't let even an admin delete issues. The app now copes with both.
- The page and the agent can both change the schedule. Plans now carry an id, apply refuses if the schedule has moved on, and undo refuses if it would cause a new clash.
- Every reason has to be true. "Cut 5 min so the panel still starts at 10:45" must name the session that really forced the cut.

### Accomplishments that we're proud of
When there is no good answer, the app says "Needs your decision" and lists the sessions, instead of hiding them.

### What we learned
Letting the agent talk and a solver decide makes the result easier to trust, because every change can be traced to a rule.

### What's next
Multi-day events, changeover time between sessions, and telling affected speakers directly.

## Best Rovo agent: bonus write-up
The app ships a `rovo:agent` with three actions:
- `get-schedule` reads the day.
- `plan-fix` takes what happened in plain words, runs the solver and saves the plan. It changes nothing in Jira.
- `apply-fix` updates Jira. It needs the id of the plan the user was shown, so a plan nobody saw can't be applied.

The agent can't invent a schedule: it picks inputs and explains the solver's result. If a name matches several sessions, it asks which one. A plan made in chat also appears on the project page, with the same timeline, Apply and Undo.

## Testing instructions for judges
1. Open the installation link as a site admin and install the app in Jira.
2. Open a Jira project where you can create issues, for example **Marketing Content (MC)** on the demo site.
3. Open **Running Late** in the project's navigation. If you don't see it, look under **More** or **Apps**.
4. Choose **Load sample event**. It creates 14 issues in that project and takes about 10 seconds.
5. "Opening keynote runs over by 15 min" is already filled in. Choose **See what breaks**, then **Show the fix**.
6. Choose **Apply to Jira**. Open the issue "Designing for the slowest connection" to see the new time and the comment. Go back and choose **Undo**.
7. Choose **Ask the Running Late agent** on the page. Rovo Chat opens on that agent and asks "Asha Rao is delayed until 11:40. How do we fix the day?" The plan appears in the chat and on the page. Reply "Yes, apply it", then choose **Confirm selected** on Rovo's review card. The page updates by itself. (If you open Rovo yourself, switch the agent at the top of the chat to **Running Late** first.)
8. **Remove event** deletes the sample issues, if the project allows deleting.

No configuration, keys or accounts are needed. Rovo is only needed for step 7.

## Video (YouTube)
**Title:** Running Late: fix a slipping event schedule in Jira (Codegeist 2026)

**Description:**
Running Late is a Forge app for Jira with a Rovo agent. When something slips at a live event, it finds the smallest repair to the day's schedule, gives a reason for every change, and updates Jira when you say so.

Recorded in the live app on an Atlassian demo site with sample data. Some waiting time is cut. The narration is a synthetic voice.
