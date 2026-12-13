// Routing service: all task state changes go through here.
//
// Key rules (see docs/DESIGN.md):
//   1. Every routing request is a numbered attempt. A task points to its current attempt.
//      An engine reply changes the task only if its attempt is still pending AND current.
//      Any other reply is recorded as "ignored" and changes nothing.
//   2. "Overdue" is derived (pending longer than 30 s at the speed it was sent with).
//      It is never stored and never changes the status: the request can still return.
//   3. Each change runs in one SQLite transaction and writes an event row.
//   4. On startup, attempts that were pending in the previous process are orphaned.

import type {
  Actor,
  AssignOption,
  AssignmentStatus,
  AssignmentView,
  AttemptStatus,
  AttemptView,
  ContributorResponse,
  ContributorView,
  Counts,
  EventView,
  Expertise,
  Priority,
  Scenario,
  StateView,
  TaskActions,
  TaskDetail,
  TaskStatus,
  TaskView,
} from '../../shared/types';
import { EXPERTISE, PRIORITIES, SCENARIOS } from '../../shared/types';
import { expertiseLabel, formatDuration } from '../../shared/format';
import type { Clock } from './clock';
import type { DB } from './db';
import type { EngineReply, EngineRequest, RoutingEngineLike } from './engine';
import { NORMAL_MAX_MS } from './engine';

/** Normal maximum (20 s) plus 10 s grace. Divided by the demo speed the attempt was sent with. */
export const OVERDUE_AFTER_MS = NORMAL_MAX_MS + 10_000;
export const ALLOWED_SPEEDS = [1, 5] as const;

export class DomainError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'invalid_state' | 'invalid_input' = 'invalid_state',
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export type ReplyOutcome = 'applied' | 'ignored' | 'unknown_attempt';

interface TaskRow {
  id: number;
  title: string;
  expertise: Expertise;
  priority: Priority;
  status: TaskStatus;
  current_attempt_id: number | null;
  assignee_id: string | null;
  attention_reason: string | null;
  created_at: number;
  updated_at: number;
}

interface AttemptRow {
  id: number;
  task_id: number;
  number: number;
  scenario: Scenario;
  status: AttemptStatus;
  candidate_count: number;
  speed: number;
  contributor_id: string | null;
  started_at: number;
  resolved_at: number | null;
  end_reason: string | null;
}

interface AssignmentRow {
  id: number;
  task_id: number;
  contributor_id: string;
  source: 'engine' | 'operator';
  attempt_id: number | null;
  status: AssignmentStatus;
  created_at: number;
  resolved_at: number | null;
  reason: string | null;
}

interface Contributor {
  id: string;
  name: string;
  expertise: Expertise[];
}

export interface CreateTaskInput {
  title: string;
  expertise: string;
  priority?: string;
  scenario?: string;
}

const isExpertise = (v: unknown): v is Expertise => EXPERTISE.includes(v as Expertise);
const isPriority = (v: unknown): v is Priority => PRIORITIES.includes(v as Priority);
const isScenario = (v: unknown): v is Scenario => SCENARIOS.includes(v as Scenario);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export class RoutingService {
  constructor(
    private readonly db: DB,
    private readonly clock: Clock,
    private readonly engine: RoutingEngineLike,
  ) {}

  // ---------------------------------------------------------------- settings

  getSpeed(): number {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = 'speed'`).get() as { value: string } | undefined;
    const speed = row ? Number(row.value) : 1;
    return speed > 0 ? speed : 1;
  }

  setSpeed(speed: number): void {
    if (!ALLOWED_SPEEDS.includes(speed as 1 | 5)) throw new DomainError('Speed must be 1 or 5.', 'invalid_input');
    this.db
      .prepare(`INSERT INTO settings (key, value) VALUES ('speed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(String(speed));
  }

  // ---------------------------------------------------------------- commands

  createTask(input: CreateTaskInput): TaskView {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) throw new DomainError('Title is required.', 'invalid_input');
    if (title.length > 120) throw new DomainError('Title must be 120 characters or fewer.', 'invalid_input');
    if (!isExpertise(input.expertise)) throw new DomainError('Unknown expertise.', 'invalid_input');
    const priority = input.priority ?? 'normal';
    if (!isPriority(priority)) throw new DomainError('Unknown priority.', 'invalid_input');
    const scenario = input.scenario ?? 'random';
    if (!isScenario(scenario)) throw new DomainError('Unknown scenario.', 'invalid_input');
    const expertise = input.expertise;

    const request = this.tx(() => {
      const now = this.clock.now();
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO tasks (title, expertise, priority, status, created_at, updated_at) VALUES (?, ?, ?, 'routing', ?, ?)`,
          )
          .run(title, expertise, priority, now, now).lastInsertRowid,
      );
      this.event(id, 'operator', 'task_created', `Task created and submitted (${expertiseLabel(expertise)}, ${priority} priority).`);
      return this.startAttempt(id, scenario);
    });
    this.dispatch(request);
    return this.taskView(this.requireTask(request.taskId));
  }

  retryRouting(taskId: number, scenario: string = 'random'): TaskView {
    if (!isScenario(scenario)) throw new DomainError('Unknown scenario.', 'invalid_input');
    const request = this.tx(() => {
      const task = this.requireTask(taskId);
      if (!this.actionsFor(task).retry) throw new DomainError(`Cannot retry routing while the task is ${task.status}.`);
      this.event(task.id, 'operator', 'retry_requested', 'Operator retried routing.');
      this.supersedePending(task, 'operator retried routing');
      this.withdrawActive(task, 'operator retried routing');
      return this.startAttempt(task.id, scenario);
    });
    this.dispatch(request);
    return this.taskView(this.requireTask(taskId));
  }

  assignManually(taskId: number, contributorId: string): TaskView {
    this.tx(() => {
      const task = this.requireTask(taskId);
      if (!this.actionsFor(task).assign) throw new DomainError(`Cannot assign while the task is ${task.status}.`);
      const contributor = this.getContributor(contributorId);
      if (!contributor) throw new DomainError('Unknown contributor.', 'not_found');
      const active = this.activeAssignment(task.id);
      if (active && active.contributor_id === contributor.id) {
        throw new DomainError(`${contributor.name} already has the offer for this task.`);
      }
      const outside = contributor.expertise.includes(task.expertise)
        ? ''
        : ` This is outside their expertise (${expertiseLabel(task.expertise)}).`;
      this.event(task.id, 'operator', 'manual_assign', `Operator assigned the task to ${contributor.name}.${outside}`);
      this.supersedePending(task, 'operator assigned manually');
      this.withdrawActive(task, 'operator assigned manually');
      this.offer(task.id, contributor, 'operator', null);
    });
    return this.taskView(this.requireTask(taskId));
  }

  cancelTask(taskId: number): TaskView {
    this.tx(() => {
      const task = this.requireTask(taskId);
      if (!this.actionsFor(task).cancel) throw new DomainError(`Cannot cancel a task that is ${task.status}.`);
      this.event(task.id, 'operator', 'task_cancelled', 'Operator cancelled the task.');
      this.supersedePending(task, 'task cancelled');
      this.withdrawActive(task, 'task cancelled', true);
      this.db
        .prepare(`UPDATE tasks SET status = 'cancelled', assignee_id = NULL, attention_reason = NULL, updated_at = ? WHERE id = ?`)
        .run(this.clock.now(), task.id);
    });
    return this.taskView(this.requireTask(taskId));
  }

  /** Simulated contributor response (there is no contributor app in this exercise). */
  respond(assignmentId: number, response: ContributorResponse): TaskView {
    const taskId = this.tx(() => {
      const a = this.db.prepare(`SELECT * FROM assignments WHERE id = ?`).get(assignmentId) as AssignmentRow | undefined;
      if (!a) throw new DomainError('Unknown assignment.', 'not_found');
      if (a.status !== 'offered' && a.status !== 'accepted') {
        throw new DomainError(`This assignment is no longer active (${a.status}).`);
      }
      const name = this.contributorName(a.contributor_id);
      const now = this.clock.now();
      const setAssignment = (status: AssignmentStatus, reason: string | null) =>
        this.db.prepare(`UPDATE assignments SET status = ?, resolved_at = ?, reason = ? WHERE id = ?`).run(status, now, reason, a.id);
      const needsAttention = (reason: string) =>
        this.db
          .prepare(`UPDATE tasks SET status = 'needs_attention', assignee_id = NULL, attention_reason = ?, updated_at = ? WHERE id = ?`)
          .run(reason, now, a.task_id);

      if (response === 'accept') {
        if (a.status !== 'offered') throw new DomainError('Only an open offer can be accepted.');
        setAssignment('accepted', null);
        this.db.prepare(`UPDATE tasks SET status = 'assigned', updated_at = ? WHERE id = ?`).run(now, a.task_id);
        this.event(a.task_id, 'contributor', 'offer_accepted', `${name} accepted. Routing for this task is complete.`);
      } else if (response === 'decline') {
        if (a.status !== 'offered') throw new DomainError('Only an open offer can be declined.');
        setAssignment('declined', 'declined by contributor');
        needsAttention(`${name} declined the offer.`);
        this.event(a.task_id, 'contributor', 'offer_declined', `${name} declined the offer. The task needs a decision.`);
      } else {
        const reason =
          a.status === 'offered'
            ? `The offer to ${name} failed before they answered.`
            : `${name}'s assignment failed before work began.`;
        setAssignment('failed', reason);
        needsAttention(reason);
        this.event(a.task_id, 'contributor', 'assignment_failed', `${reason} The task needs a decision.`);
      }
      return a.task_id;
    });
    return this.taskView(this.requireTask(taskId));
  }

  /** Called by the engine. Public so tests and the seed can drive it directly. */
  handleEngineReply(attemptId: number, reply: EngineReply): ReplyOutcome {
    return this.tx(() => {
      const attempt = this.getAttempt(attemptId);
      if (!attempt) return 'unknown_attempt';
      const task = this.requireTask(attempt.task_id);
      const now = this.clock.now();
      const after = formatDuration(now - attempt.started_at);
      const contributor = reply.kind === 'match' ? this.getContributor(reply.contributorId) : undefined;
      const replyText = contributor ? `match: ${contributor.name}` : 'no match';

      if (attempt.status !== 'pending' || task.current_attempt_id !== attempt.id) {
        const why =
          attempt.status === 'pending'
            ? 'it is no longer the current attempt'
            : `attempt #${attempt.number} was already ${attempt.status}${attempt.end_reason ? ` (${attempt.end_reason})` : ''}`;
        this.event(task.id, 'engine', 'engine_reply_ignored', `Late engine reply to attempt #${attempt.number} after ${after} ignored (${replyText}): ${why}. Nothing changed.`);
        return 'ignored';
      }

      if (contributor) {
        this.db
          .prepare(`UPDATE routing_attempts SET status = 'matched', contributor_id = ?, resolved_at = ? WHERE id = ?`)
          .run(contributor.id, now, attempt.id);
        this.event(task.id, 'engine', 'engine_matched', `Engine replied to attempt #${attempt.number} after ${after}: matched ${contributor.name}.`);
        this.offer(task.id, contributor, 'engine', attempt.id);
      } else {
        this.db.prepare(`UPDATE routing_attempts SET status = 'no_match', resolved_at = ? WHERE id = ?`).run(now, attempt.id);
        const reason =
          attempt.candidate_count === 0
            ? this.hasAnyWithExpertise(task.expertise)
              ? `No match: every contributor with ${expertiseLabel(task.expertise)} expertise already declined or failed this task.`
              : `No match: no contributor has ${expertiseLabel(task.expertise)} expertise.`
            : `No match: the engine did not pick any of the ${plural(attempt.candidate_count, 'eligible contributor')}.`;
        this.db
          .prepare(`UPDATE tasks SET status = 'needs_attention', assignee_id = NULL, attention_reason = ?, updated_at = ? WHERE id = ?`)
          .run(reason, now, task.id);
        this.event(task.id, 'engine', 'engine_no_match', `Engine replied to attempt #${attempt.number} after ${after}: no match. The task needs a decision.`);
      }
      return 'applied';
    });
  }

  /**
   * Runs once at startup. Engine requests live in memory, so any attempt that
   * was pending when the previous process stopped can never get its reply.
   * Mark them orphaned and hand the task to the operator. Nothing is lost silently.
   */
  recoverOnStartup(): number {
    return this.tx(() => {
      const pending = this.db.prepare(`SELECT * FROM routing_attempts WHERE status = 'pending'`).all() as AttemptRow[];
      const now = this.clock.now();
      for (const attempt of pending) {
        this.db
          .prepare(`UPDATE routing_attempts SET status = 'orphaned', resolved_at = ?, end_reason = 'server restarted' WHERE id = ?`)
          .run(now, attempt.id);
        const task = this.requireTask(attempt.task_id);
        if (task.current_attempt_id === attempt.id && task.status === 'routing') {
          const reason = `The server restarted while routing attempt #${attempt.number} was pending. That request is lost.`;
          this.db
            .prepare(`UPDATE tasks SET status = 'needs_attention', attention_reason = ?, updated_at = ? WHERE id = ?`)
            .run(reason, now, task.id);
          this.event(task.id, 'system', 'attempt_orphaned', `Server restarted while attempt #${attempt.number} was pending (sent ${formatDuration(now - attempt.started_at)} earlier). The request is lost. The task needs a decision.`);
        }
      }
      return pending.length;
    });
  }

  // ---------------------------------------------------------------- queries

  snapshot(): StateView {
    const tasks = this.listTasks();
    const counts: Counts = {
      routing: tasks.filter((t) => t.status === 'routing').length,
      overdue: tasks.filter((t) => t.overdue).length,
      needsAttention: tasks.filter((t) => t.status === 'needs_attention').length,
      offered: tasks.filter((t) => t.status === 'offered').length,
      assigned: tasks.filter((t) => t.status === 'assigned').length,
    };
    const speed = this.getSpeed();
    return {
      now: this.clock.now(),
      settings: { speed, overdueAfterMs: OVERDUE_AFTER_MS / speed },
      counts,
      tasks,
      contributors: this.listContributors(),
    };
  }

  listTasks(): TaskView[] {
    const rows = this.db.prepare(`SELECT * FROM tasks`).all() as TaskRow[];
    const views = rows.map((r) => this.taskView(r));
    // Tasks that need a decision first (overdue or needs attention), high priority first,
    // then work in progress (oldest first), then finished tasks (newest first).
    const key = (t: TaskView): number[] => {
      const decide = t.overdue || t.status === 'needs_attention';
      const done = t.status === 'assigned' || t.status === 'cancelled';
      return [decide ? 0 : done ? 2 : 1, t.priority === 'high' ? 0 : 1, done ? -t.updatedAt : t.createdAt, t.id];
    };
    return views.sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      for (let i = 0; i < ka.length; i++) {
        const d = (ka[i] ?? 0) - (kb[i] ?? 0);
        if (d !== 0) return d;
      }
      return 0;
    });
  }

  getTaskDetail(taskId: number): TaskDetail {
    const task = this.requireTask(taskId);
    const attempts = (this.db.prepare(`SELECT * FROM routing_attempts WHERE task_id = ? ORDER BY id`).all(taskId) as AttemptRow[]).map(
      (a) => this.attemptView(a),
    );
    const assignmentRows = this.db.prepare(`SELECT * FROM assignments WHERE task_id = ? ORDER BY id`).all(taskId) as AssignmentRow[];
    const attemptNumbers = new Map(attempts.map((a) => [a.id, a.number]));
    const assignments: AssignmentView[] = assignmentRows.map((a) => ({
      id: a.id,
      contributorId: a.contributor_id,
      contributorName: this.contributorName(a.contributor_id),
      source: a.source,
      attemptNumber: a.attempt_id === null ? null : (attemptNumbers.get(a.attempt_id) ?? null),
      status: a.status,
      createdAt: a.created_at,
      resolvedAt: a.resolved_at,
      reason: a.reason,
    }));
    const events = this.db
      .prepare(`SELECT id, at, actor, type, message FROM events WHERE task_id = ? ORDER BY id`)
      .all(taskId) as EventView[];
    const active = this.activeAssignment(taskId);
    const load = this.contributorLoad();
    const assignOptions: AssignOption[] = this.allContributors()
      .map((c) => ({
        id: c.id,
        name: c.name,
        hasExpertise: c.expertise.includes(task.expertise),
        openOffers: load.get(c.id)?.offers ?? 0,
        activeAssignments: load.get(c.id)?.accepted ?? 0,
      }))
      .sort((a, b) => Number(b.hasExpertise) - Number(a.hasExpertise) || a.name.localeCompare(b.name));
    return {
      task: this.taskView(task),
      attempts,
      assignments,
      events,
      actions: this.actionsFor(task),
      activeAssignmentId: active?.id ?? null,
      assignOptions,
    };
  }

  listContributors(): ContributorView[] {
    const load = this.contributorLoad();
    return this.allContributors().map((c) => ({
      ...c,
      openOffers: load.get(c.id)?.offers ?? 0,
      activeAssignments: load.get(c.id)?.accepted ?? 0,
    }));
  }

  // ---------------------------------------------------------------- internals

  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  private dispatch(request: EngineRequest & { taskId: number }): void {
    this.engine.send(request, (attemptId, reply) => {
      try {
        this.handleEngineReply(attemptId, reply);
      } catch (err) {
        // A reply must never crash the process. Log it; the task stays as it was.
        console.error(`Failed to handle engine reply for attempt ${attemptId}:`, err);
      }
    });
  }

  private startAttempt(taskId: number, scenario: Scenario): EngineRequest & { taskId: number } {
    const task = this.requireTask(taskId);
    // Contributors who already declined or failed this task are not sent again.
    const excluded = new Set(
      (
        this.db
          .prepare(`SELECT DISTINCT contributor_id AS id FROM assignments WHERE task_id = ? AND status IN ('declined', 'failed')`)
          .all(taskId) as { id: string }[]
      ).map((r) => r.id),
    );
    const withExpertise = this.allContributors().filter((c) => c.expertise.includes(task.expertise));
    const candidates = withExpertise.filter((c) => !excluded.has(c.id));
    const skipped = withExpertise.length - candidates.length;
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM routing_attempts WHERE task_id = ?`).get(taskId) as { n: number };
    const number = n + 1;
    const now = this.clock.now();
    const attemptId = Number(
      this.db
        .prepare(
          `INSERT INTO routing_attempts (task_id, number, scenario, status, candidate_count, speed, started_at)
           VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .run(taskId, number, scenario, candidates.length, this.getSpeed(), now).lastInsertRowid,
    );
    this.db
      .prepare(
        `UPDATE tasks SET status = 'routing', current_attempt_id = ?, assignee_id = NULL, attention_reason = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(attemptId, now, taskId);
    const scenarioNote = scenario === 'random' ? '' : ` Scenario: ${scenario.replace(/_/g, ' ')}.`;
    const skippedNote = skipped > 0 ? ` Skipped ${plural(skipped, 'contributor')} who declined or failed this task before.` : '';
    this.event(taskId, 'system', 'routing_started', `Routing attempt #${number} sent to the engine with ${plural(candidates.length, 'eligible contributor')}.${skippedNote}${scenarioNote}`);
    return { taskId, attemptId, expertise: task.expertise, candidateIds: candidates.map((c) => c.id), scenario };
  }

  private offer(taskId: number, contributor: Contributor, source: 'engine' | 'operator', attemptId: number | null): void {
    const now = this.clock.now();
    this.db
      .prepare(
        `INSERT INTO assignments (task_id, contributor_id, source, attempt_id, status, created_at) VALUES (?, ?, ?, ?, 'offered', ?)`,
      )
      .run(taskId, contributor.id, source, attemptId, now);
    this.db
      .prepare(`UPDATE tasks SET status = 'offered', assignee_id = ?, attention_reason = NULL, updated_at = ? WHERE id = ?`)
      .run(contributor.id, now, taskId);
    this.event(taskId, 'system', 'offer_sent', `Offer sent to ${contributor.name}. Waiting for their answer.`);
  }

  private supersedePending(task: TaskRow, reason: string): void {
    const attempt = task.current_attempt_id === null ? undefined : this.getAttempt(task.current_attempt_id);
    if (!attempt || attempt.status !== 'pending') return;
    this.db
      .prepare(`UPDATE routing_attempts SET status = 'superseded', resolved_at = ?, end_reason = ? WHERE id = ?`)
      .run(this.clock.now(), reason, attempt.id);
    this.event(task.id, 'system', 'attempt_superseded', `Attempt #${attempt.number} superseded (${reason}). If the engine still replies to it, the reply will be ignored.`);
  }

  private withdrawActive(task: TaskRow, reason: string, includeAccepted = false): void {
    const active = this.activeAssignment(task.id);
    if (!active || (active.status === 'accepted' && !includeAccepted)) return;
    this.db
      .prepare(`UPDATE assignments SET status = 'withdrawn', resolved_at = ?, reason = ? WHERE id = ?`)
      .run(this.clock.now(), reason, active.id);
    const what = active.status === 'accepted' ? 'Assignment of' : 'Offer to';
    this.event(task.id, 'system', 'offer_withdrawn', `${what} ${this.contributorName(active.contributor_id)} withdrawn (${reason}).`);
  }

  private actionsFor(task: TaskRow): TaskActions {
    const open = task.status === 'routing' || task.status === 'offered' || task.status === 'needs_attention';
    const active = this.activeAssignment(task.id);
    const respond: ContributorResponse[] = !active ? [] : active.status === 'offered' ? ['accept', 'decline', 'fail'] : ['fail'];
    return { retry: open, assign: open, cancel: open || task.status === 'assigned', respond };
  }

  private event(taskId: number, actor: Actor, type: string, message: string): void {
    this.db
      .prepare(`INSERT INTO events (task_id, at, actor, type, message) VALUES (?, ?, ?, ?, ?)`)
      .run(taskId, this.clock.now(), actor, type, message);
  }

  private requireTask(id: number): TaskRow {
    const row = this.db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined;
    if (!row) throw new DomainError(`Task ${id} not found.`, 'not_found');
    return row;
  }

  private getAttempt(id: number): AttemptRow | undefined {
    return this.db.prepare(`SELECT * FROM routing_attempts WHERE id = ?`).get(id) as AttemptRow | undefined;
  }

  private activeAssignment(taskId: number): AssignmentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM assignments WHERE task_id = ? AND status IN ('offered', 'accepted')`)
      .get(taskId) as AssignmentRow | undefined;
  }

  private allContributors(): Contributor[] {
    const rows = this.db.prepare(`SELECT id, name, expertise FROM contributors ORDER BY name`).all() as {
      id: string;
      name: string;
      expertise: string;
    }[];
    return rows.map((r) => ({ id: r.id, name: r.name, expertise: JSON.parse(r.expertise) as Expertise[] }));
  }

  private hasAnyWithExpertise(expertise: Expertise): boolean {
    return this.allContributors().some((c) => c.expertise.includes(expertise));
  }

  private getContributor(id: string): Contributor | undefined {
    return this.allContributors().find((c) => c.id === id);
  }

  private contributorName(id: string): string {
    return this.getContributor(id)?.name ?? id;
  }

  private contributorLoad(): Map<string, { offers: number; accepted: number }> {
    const rows = this.db
      .prepare(`SELECT contributor_id AS id, status, COUNT(*) AS n FROM assignments WHERE status IN ('offered', 'accepted') GROUP BY contributor_id, status`)
      .all() as { id: string; status: 'offered' | 'accepted'; n: number }[];
    const load = new Map<string, { offers: number; accepted: number }>();
    for (const r of rows) {
      const entry = load.get(r.id) ?? { offers: 0, accepted: 0 };
      if (r.status === 'offered') entry.offers = r.n;
      else entry.accepted = r.n;
      load.set(r.id, entry);
    }
    return load;
  }

  private attemptView(a: AttemptRow): AttemptView {
    return {
      id: a.id,
      number: a.number,
      scenario: a.scenario,
      status: a.status,
      candidateCount: a.candidate_count,
      speed: a.speed,
      contributorId: a.contributor_id,
      contributorName: a.contributor_id ? this.contributorName(a.contributor_id) : null,
      startedAt: a.started_at,
      resolvedAt: a.resolved_at,
      endReason: a.end_reason,
    };
  }

  private taskView(row: TaskRow): TaskView {
    const now = this.clock.now();
    const attempt = row.current_attempt_id === null ? undefined : this.getAttempt(row.current_attempt_id);
    const pending = attempt?.status === 'pending' && row.status === 'routing';
    const pendingForMs = pending && attempt ? now - attempt.started_at : null;
    const overdue = pendingForMs !== null && attempt !== undefined && pendingForMs > OVERDUE_AFTER_MS / attempt.speed;
    return {
      id: row.id,
      title: row.title,
      expertise: row.expertise,
      priority: row.priority,
      status: row.status,
      assigneeId: row.assignee_id,
      assigneeName: row.assignee_id ? this.contributorName(row.assignee_id) : null,
      attentionReason: row.attention_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ageMs: now - row.created_at,
      currentAttempt: attempt ? this.attemptView(attempt) : null,
      pendingForMs,
      overdue,
      assignedBy: this.activeAssignment(row.id)?.source ?? null,
    };
  }
}
