# Review notes

After the first working version (all tests green, all 4 use cases working in the browser), I did a separate review pass of the code and the UI. These are the findings and what changed.

## 1. The task drawer could act on the wrong task (high, fixed)

**Found:** I opened task #5 (an open offer to Chen Wei) and then clicked task #3. For up to one second, the drawer showed the header "Task #3" but the content of task #5, with the Accept / Decline / Fail buttons for task #5's offer. A click in that second would answer the offer of a different task from the one the operator selected.

**Cause:** the drawer component was reused for the new task. The polling hook kept the old data until the next poll.

**Fix:** the drawer now remounts for each task (`key={selectedId}`), so it starts empty and loads the right task. I reproduced the bug in the browser before the fix and checked it again after the fix.

**Related fix:** the polling hook now numbers its requests and drops a response that is older than one already shown. Before, a slow poll could overwrite the result of an operator action for a second.

## 2. A retry could go back to the contributor who just declined (product, changed)

**Found:** after a decline, "Retry routing" sent the same candidates to the engine, so the engine could pick the same person again.

**Change:** a retry now skips contributors who declined or failed this task. The history says how many were skipped. If nobody is left, the result is "no match" with that reason. The operator can still assign anyone manually. A test covers this.

## 3. The table showed a misleading routing result (low, fixed)

**Found:** a task that a contributor declined showed "Attempt #1: matched" in the Routing column, next to the status "Needs attention".

**Fix:** for tasks that need attention, the column now shows the reason, for example "Chen Wei declined the offer."

## 4. The overdue text gave wrong times at demo speed (low, fixed)

**Found:** the drawer said "Normal replies take 5-20 s" while demo speed was on, but the real range was 1-4 s.

**Fix:** each attempt now returns the speed it was sent with, and the text shows the range for that speed.

## 5. Two small text problems in the UI (low, fixed)

**Found:** I took marked screenshots of every flow and read them one by one. I found two text problems:

- The Assign manually list said "1 offers" for a contributor with one open offer.
- After the operator chose the assignee, the Routing column still showed the old engine result, for example "Attempt #1: no match" next to the status "Offered".

**Fix:** the list now says "1 offer". Each task now reports who made its active assignment (`assignedBy`: engine or operator). When the operator chose the assignee, the Routing column says "Chosen manually by the operator". The tests check `assignedBy` for the engine path, the manual path, and after a late engine reply.

## Checked and found correct

- A late reply after a manual assignment, a retry or a cancel changes nothing (tests in `server/test/service.test.ts`).
- Two active assignees are not possible: the service checks it, and a partial unique index in SQLite enforces it.
- Restart while 2 tasks were routing: both moved to "needs attention" with the reason (tested in code and by hand).
- No state is held only in memory except the engine timers, and startup recovery handles those.
- A reply timer for a cancelled task still fires, but the reply is ignored. Timers are short (at most 90 s), so this is acceptable.
