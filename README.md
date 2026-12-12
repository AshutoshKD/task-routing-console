# Task Routing Console

An operator console for routing tasks to contributors through a routing engine that is slow and sometimes never answers.

The operator can see every task with its age, status and routing progress, create and submit tasks, step in at any time (retry, assign manually, cancel), recover tasks that were declined or failed, and read the full history of each task.

## Run it

Needs Node 20 or later.

```bash
npm install
npm run dev
```

Open http://localhost:5173. The API runs on port 3001. The first start creates `data/app.db` with 8 contributors and 6 sample tasks.

| Command | What it does |
|---|---|
| `npm run dev` | API and UI with reload |
| `npm test` | All tests (Vitest) |
| `npm run typecheck` | TypeScript check |
| `npm run reset-db` | Delete the database. The next start seeds it again. |

## Try the use cases

Turn on **Demo speed x5** first. All engine delays and the overdue threshold are then 5 times shorter.

1. **Routine assignment:** New task, finance, scenario `random` or `fast_match`. The engine offers it to a finance contributor. Open the task and click **Accept**.
2. **Unresolved routing:** New task, high priority, scenario `never_returns`. After the overdue threshold, the task gets an **Overdue** flag and moves to the top. It stays in `routing`, because the request might still return.
3. **Intervention while pending:** New task, scenario `late_reply`. When it is overdue, use **Assign manually**. When the old request replies later, the history shows "Late engine reply ... ignored" and nothing changes.
4. **Recovery:** Open an offered task and click **Decline** or **Fail**. The task moves to **Needs attention** with the reason. **Retry routing** skips the contributor who declined.
5. **Restart:** Submit a `late_reply` or `never_returns` task, stop the server (Ctrl+C) and run `npm run dev` again. The task is in **Needs attention** with the reason "The server restarted while routing attempt #1 was pending".
6. **No match:** Submit a `legal` task. Nobody has legal expertise, so the engine reports no match.

## Design decisions

The full reasons are in [docs/DESIGN.md](docs/DESIGN.md). In short:

1. **Each routing request is a numbered attempt.** A reply changes the task only if its attempt is still pending and current. Every other reply is recorded as ignored. This makes every operator action safe while a request is pending.
2. **Overdue is a flag, not a timeout.** After 30 s (20 s normal maximum + 10 s grace), the task is flagged and sorted to the top. The status does not change, because the system cannot know if the request is slow or lost. The operator decides.
3. **The database enforces the rules.** SQLite partial unique indexes allow at most one pending attempt and at most one active assignee per task. Each change and its history event are written in one transaction.
4. **Restarts are explicit.** On startup, pending attempts become `orphaned` and their tasks move to `needs_attention` with the reason. A refresh is always safe.
5. **Retry skips contributors who declined or failed the task.** The operator can still assign anyone manually, also outside the expertise (recorded as an override).
6. **Deterministic engine.** Injected clock and random source. Scenarios per request for tests and demos.

## Assumptions

- One operator. No login.
- A task needs exactly one expertise area. Contributors can have several.
- The engine receives only contributors with the right expertise and picks one at random among them.
- A manual assignment is an offer. The contributor still accepts or declines.
- "Fails before work begins" covers an offer that fails before an answer and an accepted assignment that fails before work starts. Both send the task back to the operator.
- The contributor's answer is simulated with buttons. There is no contributor app.

## Tradeoffs

- **Polling every second instead of WebSockets.** Simple and safe after a refresh. Enough for one operator and a small number of tasks.
- **No automatic retry.** Safer, because a retry is a guess. The cost: an overdue task waits until the operator acts. The UI makes those tasks very visible.
- **The engine runs in the API process.** It is easy to run and test. The cost is that a restart loses pending requests, which the recovery step makes visible.
- **One `/api/state` endpoint for the whole screen.** It is simple and consistent. It would need paging for many tasks.

## Intentional omissions

- Authentication and roles.
- Contributor capacity and load balancing (the load is shown, not enforced).
- A timeout for offers that the contributor never answers.
- Work tracking after a contributor accepts. The brief says routing is complete then.
- A smart matching algorithm.
- Deployment.

## What I would do next

1. A per-priority retry policy that the operator can turn on, for example "retry high-priority tasks automatically once when overdue".
2. A timeout and reminder for offers that the contributor does not answer.
3. Contributor capacity, so that the engine skips people who are full.
4. Server-sent events instead of polling.
5. Metrics: the share of requests that go overdue or never return, so that a team can see if the engine gets worse.

## Tests

`server/test/service.test.ts` covers the domain rules with a fake clock: routine flow, the 80/20 behaviour, overdue, late replies after manual assignment / retry / cancel, decline and fail recovery, skipping a contributor who declined, no match, restart recovery, several tasks at once, and the database invariants. `server/test/api.test.ts` covers the HTTP layer, including error codes, and the seed.

Review notes from the review pass are in [docs/REVIEW.md](docs/REVIEW.md).
