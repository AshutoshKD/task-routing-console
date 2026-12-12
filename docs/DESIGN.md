# Design

This file records the design decisions and the reasons for them. The brief is in `docs/BRIEF.md`.

## The hard parts

1. **A routing request can stay pending forever, with no signal.** The system cannot tell "slow" from "lost". Any automatic timeout would be a guess that can be wrong.
2. **The operator can act while a request is pending, and that request can still return.** A late reply must never undo the operator's decision or create a second assignee.
3. **Restarts.** The engine requests live in memory. After a restart, their replies can never arrive, so the tasks that waited for them must not wait forever without a visible reason.
4. **Several tasks route at the same time.** Each task must move on its own, without shared state that can mix them up.

## Task lifecycle

```
               engine match                 contributor accepts
  routing ─────────────────────▶ offered ─────────────────────▶ assigned
   │  ▲  (overdue = a flag,        │  ▲                              │
   │  │   not a state)             │  │ operator: assign manually    │ fails before
   │  │                            │  │                              │ work begins
   │  └── operator: retry ─────────┼──┘                              │
   │                               │ declined / failed               │
   │ engine: no match              ▼                                 │
   │ server restart ──────▶ needs_attention ◀───────────────────────┘
   │                        (always has a reason)
   └── operator: cancel (from any open state) ──▶ cancelled
```

- `routing`: one attempt is pending. The UI shows how long it has been pending.
- `offered`: one contributor has an open offer, from the engine or from the operator.
- `assigned`: the contributor accepted. Routing is complete (the brief says so).
- `needs_attention`: the system cannot continue without a person. The task always stores the reason.
- `cancelled`: closed by the operator.

## Decisions

### 1. Every routing request is a numbered attempt

A task has a `current_attempt_id`. An engine reply changes the task only when its attempt is still `pending` and still current. Every other reply is written to the history as "Late engine reply ... ignored", with the reason, and changes nothing. Retry, manual assignment and cancel first mark the pending attempt as `superseded`.

Why: the engine cannot be cancelled, so the app must be safe when the reply arrives later. A version check is simple, and it is easy to test.

### 2. "Overdue" is a flag, not a timeout

A pending attempt becomes overdue after 30 s: the normal maximum of 20 s plus 10 s grace. The value is derived when the API reads the task. It is never stored, and it never changes the status. Overdue tasks, and high-priority tasks first, go to the top of the list. The drawer explains that the request may be slow or lost, and lists the choices.

Why: the brief says that the operator cannot know if a request is slow or lost. A system that marks the task as failed after a timeout would also be guessing. A person decides, and decision 1 keeps every choice safe.

### 3. The database enforces the invariants

SQLite is the single source of truth. Two partial unique indexes enforce the rules in the database itself:

- At most one `pending` attempt for each task.
- At most one `offered` or `accepted` assignment for each task (the brief: "at most one active assignee").

Every change runs in one transaction and writes an event row in the same transaction.

### 4. Restart recovery is explicit

On startup, every attempt that is still `pending` becomes `orphaned`. If it was the current attempt, the task moves to `needs_attention` with the reason "The server restarted while routing attempt #N was pending". A browser refresh is always safe, because the UI only reads the API.

Why: in-memory timers die with the process. It is better to say so than to keep a task in `routing` that can never finish.

### 5. A retry skips contributors who declined or failed the task

The engine receives only contributors with the right expertise who have not declined or failed this task before. If nobody is left, the result is "no match" with that reason. The operator can still assign anyone manually.

### 6. The operator can override expertise

Manual assignment lists contributors with the expertise first, and the others under "override". An override is written to the history. Reason: there is a real case (legal) where nobody has the expertise, and the operator must still be able to act.

### 7. Contributors answer through simulated buttons

There is no contributor app. The drawer has Accept, Decline and Fail buttons that stand in for the contributor. A manual assignment is also an offer: the contributor must still accept.

### 8. The engine simulation is deterministic when needed

The engine gets an injected clock and random source. Each request can use a scenario:

| Scenario | Behaviour (at normal speed) |
|---|---|
| `random` | The brief: 20% never return; others return in 5 to 20 s with a random eligible contributor |
| `fast_match` | Returns after 5 s with a match |
| `slow_match` | Returns after 20 s with a match |
| `late_reply` | Returns after 90 s, long after the overdue flag |
| `no_match` | Returns after 8 s with no match |
| `never_returns` | Never returns |

"Demo speed x5" divides the delays and the overdue threshold by 5. Each attempt stores the speed it was sent with, so a change of speed does not make old attempts overdue by mistake.

## Data model

| Table | Purpose |
|---|---|
| `contributors` | id, name, expertise (JSON list) |
| `tasks` | title, expertise, priority, status, current attempt, assignee, attention reason, timestamps |
| `routing_attempts` | number for each task, scenario, status (`pending`, `matched`, `no_match`, `superseded`, `orphaned`), candidate count, speed, timing, end reason |
| `assignments` | contributor, source (`engine` or `operator`), status (`offered`, `accepted`, `declined`, `failed`, `withdrawn`), reason |
| `events` | the history for each task: time, actor (`system`, `engine`, `operator`, `contributor`), type, message |
| `settings` | demo speed |

## Code layout

| Path | What it does |
|---|---|
| `server/src/engine.ts` | The engine simulation. `planReply` is a pure function; `SimulatedRoutingEngine` schedules the reply. |
| `server/src/service.ts` | All state changes and queries. No HTTP code. |
| `server/src/db.ts` | Schema and invariants. |
| `server/src/app.ts` | HTTP routes with input validation. |
| `server/src/index.ts` | Startup: open the database, recover, seed, listen. |
| `server/src/seed.ts` | Seed data, built through the real service so that the history is consistent. |
| `web/src/` | React UI. It polls `/api/state` every second. |
| `shared/` | Types and formatting shared by server and UI. |
