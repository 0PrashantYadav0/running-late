# Devpost form answers, in form order

## 1. Project overview

**Project name**

Running Late

**Elevator pitch** (200 characters max)

When a live event slips, get the smallest fix to the day's schedule, with a reason for every change, straight into Jira.

## 2. Project details

**About the project**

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

**Built with**

atlassian-forge, jira, rovo, javascript, node.js, vite, vitest

**Try it out link**

https://github.com/0PrashantYadav0/running-late

**Demo video URL**

https://youtu.be/6UrBFAXuxws

## 3. Additional info

**What date did you start this project?**

December 22, 2026

**New or existing?**

New

**Installation link**

```
https://developer.atlassian.com/console/install/101b854c-be8c-4274-83a4-9e74baf6749f?signature=AYABeO6kJt487GiTjGNBMigY05sAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLGVfiKe%2BFPl5pYgD2An%2BnQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDAdp%2BNc0tlDPRHKV3QIBEIA76PBCNdaUFfTfahwcaifK4%2BY7ZtNBcjQvYxZfKvPHvRZuH%2FW799mv6lH5exzrjER37yDuOnZIa6adPHoAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHTLf5IPpngHz64%2BCDsVVBiAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMe%2BArTHs4nXp7pW4AAgEQgDu94RUbD9MD%2FWm3rht%2Fq969eDa24rhp2MsatQ7%2F5Bh5zZ44pSWE%2F7JxmbTVaCfjcys4K1%2Fo3%2BZlIZWySgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAfxySNZQB7e0ouTspIQWZJ8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAy%2FaesQO6qAMyMx39ACARCAOyTRKCKJ5g858NwSd%2BuK60rxcYq0u%2BdQwqAfiXgDGe4FT8foFZkYhq3tyWFplEYULsrosc7yiieVG2XjAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAU%2B9JYy2pqiY1D%2BmMw5Hoz%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJwnyRl1F%2FDqOi%2F9DmJM03ScGtw4Y0ema641j39v7CSsonPAxBsWSVtneUlBddYrjgahisWV5ihDCKWeva4tEcUmVk%3D&product=jira
```

**Testing instructions**

1. Open the installation link as a site admin and install the app in Jira.
2. Open a Jira project where you can create issues, for example **Marketing Content (MC)** on the demo site.
3. Open **Running Late** in the project's navigation. If you don't see it, look under **More** or **Apps**.
4. Choose **Load sample event**. It creates 14 issues in that project and takes about 10 seconds.
5. "Opening keynote runs over by 15 min" is already filled in. Choose **See what breaks**, then **Show the fix**.
6. Choose **Apply to Jira**. Open the issue "Designing for the slowest connection" to see the new time and the comment. Go back and choose **Undo**.
7. Choose **Ask the Running Late agent** on the page. Rovo Chat opens on that agent and asks "Asha Rao is delayed until 11:40. How do we fix the day?" The plan appears in the chat and on the page. Reply "Yes, apply it", then choose **Confirm selected** on Rovo's review card. The page updates by itself. (If you open Rovo yourself, switch the agent at the top of the chat to **Running Late** first.)
8. **Remove event** deletes the sample issues, if the project allows deleting.

No configuration, keys or accounts are needed. Rovo is only needed for step 7.

If the installation link is cut off anywhere, the full link is in the README: https://github.com/0PrashantYadav0/running-late

**App ID**

101b854c-be8c-4274-83a4-9e74baf6749f

**How the project meets the main technology requirement**

Running Late is built and deployed on Atlassian Forge, and integrates with Jira and Rovo. Its Forge manifest declares:
- a `jira:projectPage` module (Custom UI), where the producer sees and repairs the day
- a `rovo:agent` module, the Running Late agent
- three `action` modules the agent uses: `get-schedule`, `plan-fix` and `apply-fix`

Sessions are Jira issues, read and written with the Jira REST API as the signed-in user. Plans and undo data are kept in Forge storage. The app was newly created during the submission period.

The app ships a `rovo:agent` with three actions:
- `get-schedule` reads the day.
- `plan-fix` takes what happened in plain words, runs the solver and saves the plan. It changes nothing in Jira.
- `apply-fix` updates Jira. It needs the id of the plan the user was shown, so a plan nobody saw can't be applied.

The agent can't invent a schedule: it picks inputs and explains the solver's result. If a name matches several sessions, it asks which one. A plan made in chat also appears on the project page, with the same timeline, Apply and Undo.

**Category**

Apps for Specialized Industries

**Why this track**

Running Late is for people who produce conferences and company events. Their problem is specific to that work: a day of sessions that share rooms and speakers, with fixed points such as lunch and a livestream that can't move. A general task tool doesn't know that a speaker can't be on two stages, that a workshop needs enough seats, or that a published start time can't move earlier. Those are the rules the app is built on.

**Bonus prize**

Best Agents - Rovo/Assignable agents

**Marketplace URL**

Leave empty.

**Experience building with Forge**

What worked well: one manifest covers the Jira page, the Rovo agent and its actions, so the page and the agent share the same backend code. Storage and Jira calls as the signed-in user needed no servers or keys, and going from a change to a live deployment took about a minute.

What we struggled with: Jira projects differ a lot. Some don't allow labels on new issues, and one doesn't let an admin delete issues, so we had to handle both. The page also has no built-in way to know that the agent changed something, so it checks for changes itself.

What we would improve: a built-in event that tells an open page when one of the app's agent actions has run. We would also like control over Rovo's confirmation card. It shows our raw plan id, and a plain summary of the change would help people decide.

**AI tools used**

Claude Code (Claude Opus) was used throughout: researching the idea, planning, writing and reviewing the code and tests, recording and editing the demo video, and drafting this text. The video's narration is a synthetic voice made with Kokoro, an open text-to-speech model. In the product itself, Rovo runs the agent, and a solver without AI decides the schedule.
