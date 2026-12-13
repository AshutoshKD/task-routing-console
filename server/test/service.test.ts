import { describe, expect, it } from 'vitest';
import { sequenceRng } from '../src/clock';
import { LATE_REPLY_MS, NORMAL_MAX_MS, NORMAL_MIN_MS } from '../src/engine';
import { DomainError, OVERDUE_AFTER_MS } from '../src/service';
import { makeHarness } from './helpers';

describe('routine assignment (U1)', () => {
  it('routes, offers, and completes when the contributor accepts', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Budget review', expertise: 'finance', scenario: 'fast_match' });
    expect(task.status).toBe('routing');
    expect(task.currentAttempt?.number).toBe(1);

    h.clock.advance(NORMAL_MIN_MS);
    const offered = h.service.getTaskDetail(task.id);
    expect(offered.task.status).toBe('offered');
    expect(offered.task.assigneeId).toBe('c-ana'); // rng 0 picks the first eligible contributor
    expect(offered.task.assignedBy).toBe('engine');
    expect(offered.actions.respond).toEqual(['accept', 'decline', 'fail']);

    h.service.respond(offered.activeAssignmentId!, 'accept');
    const done = h.service.getTaskDetail(task.id);
    expect(done.task.status).toBe('assigned');
    expect(done.actions).toMatchObject({ retry: false, assign: false });
    expect(h.events(task.id)).toEqual(['task_created', 'routing_started', 'engine_matched', 'offer_sent', 'offer_accepted']);
  });

  it('sends only contributors with the matching expertise to the engine', () => {
    const h = makeHarness({ rng: sequenceRng([0.99]) });
    const task = h.service.createTask({ title: 'Ops plan', expertise: 'operations', scenario: 'fast_match' });
    expect(task.currentAttempt?.candidateCount).toBe(1);
    h.clock.advance(NORMAL_MIN_MS);
    expect(h.service.getTaskDetail(task.id).task.assigneeId).toBe('c-gus');
  });
});

describe('random scenario follows the brief', () => {
  it('never returns when the first draw is under 20%', () => {
    const h = makeHarness({ rng: sequenceRng([0.1]) });
    const task = h.service.createTask({ title: 'Lost', expertise: 'finance' });
    h.clock.advance(10 * 60_000);
    expect(h.service.getTaskDetail(task.id).task.status).toBe('routing');
    expect(h.clock.pendingTimers).toBe(0);
  });

  it('returns between 5 and 20 seconds otherwise', () => {
    const h = makeHarness({ rng: sequenceRng([0.5, 0.5, 0]) }); // returns; delay 12.5 s; first candidate
    const task = h.service.createTask({ title: 'Normal', expertise: 'finance' });
    h.clock.advance(12_000);
    expect(h.service.getTaskDetail(task.id).task.status).toBe('routing');
    h.clock.advance(1_000);
    expect(h.service.getTaskDetail(task.id).task.status).toBe('offered');
  });
});

describe('unresolved routing (U2)', () => {
  it('flags a pending attempt as overdue but does not change its status', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Urgent audit', expertise: 'healthcare', priority: 'high', scenario: 'never_returns' });

    h.clock.advance(NORMAL_MAX_MS);
    expect(h.service.getTaskDetail(task.id).task.overdue).toBe(false);

    h.clock.advance(OVERDUE_AFTER_MS - NORMAL_MAX_MS + 1);
    const view = h.service.getTaskDetail(task.id).task;
    expect(view.overdue).toBe(true);
    expect(view.status).toBe('routing');
    expect(view.pendingForMs).toBe(OVERDUE_AFTER_MS + 1);
  });

  it('sorts overdue high-priority tasks to the top', () => {
    const h = makeHarness();
    const normal = h.service.createTask({ title: 'Normal', expertise: 'finance', scenario: 'never_returns' });
    const high = h.service.createTask({ title: 'High', expertise: 'finance', priority: 'high', scenario: 'never_returns' });
    const fresh = h.service.createTask({ title: 'Fresh', expertise: 'finance', priority: 'high', scenario: 'late_reply' });
    // Nothing overdue yet: in-progress tasks, high priority first, then oldest first.
    expect(h.service.listTasks().map((t) => t.id)).toEqual([high.id, fresh.id, normal.id]);
    h.clock.advance(OVERDUE_AFTER_MS + 1);
    const order = h.service.listTasks().map((t) => t.id);
    expect(order.slice(0, 2)).toEqual([high.id, fresh.id]);
    expect(order[2]).toBe(normal.id);
    expect(h.service.snapshot().counts.overdue).toBe(3);
  });

  it('scales the overdue threshold by the speed the attempt was sent with', () => {
    const h = makeHarness();
    h.service.setSpeed(5);
    const fast = h.service.createTask({ title: 'Demo', expertise: 'finance', scenario: 'never_returns' });
    h.service.setSpeed(1);
    const slow = h.service.createTask({ title: 'Real', expertise: 'finance', scenario: 'never_returns' });
    h.clock.advance(OVERDUE_AFTER_MS / 5 + 1);
    expect(h.service.getTaskDetail(fast.id).task.overdue).toBe(true);
    expect(h.service.getTaskDetail(slow.id).task.overdue).toBe(false);
  });
});

describe('human intervention while routing is pending (U3)', () => {
  it('ignores a late engine reply after a manual assignment', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Clinical data audit', expertise: 'finance', scenario: 'late_reply' });
    h.clock.advance(OVERDUE_AFTER_MS + 1);

    h.service.assignManually(task.id, 'c-ben');
    const before = h.service.getTaskDetail(task.id);
    expect(before.task.status).toBe('offered');
    expect(before.task.assigneeId).toBe('c-ben');
    expect(before.task.assignedBy).toBe('operator');
    expect(before.attempts[0]?.status).toBe('superseded');

    h.clock.advance(LATE_REPLY_MS); // the engine now replies with Ana
    const after = h.service.getTaskDetail(task.id);
    expect(after.task.status).toBe('offered');
    expect(after.task.assigneeId).toBe('c-ben');
    expect(after.assignments).toHaveLength(1);
    expect(after.task.assignedBy).toBe('operator'); // the late reply did not replace the operator's choice
    expect(after.attempts[0]?.status).toBe('superseded');
    expect(h.events(task.id).at(-1)).toBe('engine_reply_ignored');
    expect(after.events.at(-1)?.message).toMatch(/attempt #1 .*ignored.*Ana Ruiz/);
  });

  it('ignores the old reply after a retry and applies the new one', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Model check', expertise: 'finance', scenario: 'late_reply' });
    h.clock.advance(OVERDUE_AFTER_MS + 1);
    h.service.retryRouting(task.id, 'fast_match');
    h.clock.advance(NORMAL_MIN_MS);
    const offered = h.service.getTaskDetail(task.id);
    expect(offered.task.status).toBe('offered');
    expect(offered.task.currentAttempt?.number).toBe(2);
    h.service.respond(offered.activeAssignmentId!, 'accept');

    h.clock.advance(LATE_REPLY_MS); // attempt #1 finally replies
    const done = h.service.getTaskDetail(task.id);
    expect(done.task.status).toBe('assigned');
    expect(done.assignments.filter((a) => a.status === 'accepted')).toHaveLength(1);
    expect(h.events(task.id).at(-1)).toBe('engine_reply_ignored');
  });

  it('ignores a reply that arrives after the task was cancelled', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Drop me', expertise: 'finance', scenario: 'slow_match' });
    h.service.cancelTask(task.id);
    h.clock.advance(NORMAL_MAX_MS);
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.task.status).toBe('cancelled');
    expect(detail.assignments).toHaveLength(0);
    expect(h.events(task.id).at(-1)).toBe('engine_reply_ignored');
  });

  it('replaces an open offer when the operator assigns someone else', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Switch', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);
    const first = h.service.getTaskDetail(task.id).activeAssignmentId!;
    h.service.assignManually(task.id, 'c-ben');
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.assignments.map((a) => a.status)).toEqual(['withdrawn', 'offered']);
    expect(() => h.service.respond(first, 'accept')).toThrow(/no longer active \(withdrawn\)/);
  });

  it('allows a manual assignment outside the expertise and records it', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Contract', expertise: 'legal', scenario: 'no_match' });
    h.clock.advance(10_000);
    h.service.assignManually(task.id, 'c-gus');
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.task.status).toBe('offered');
    expect(detail.events.find((e) => e.type === 'manual_assign')?.message).toMatch(/outside their expertise/);
  });
});

describe('recovery (U4)', () => {
  it('moves a declined task to needs attention, and a retry routes it again', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Dashboard', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);
    h.service.respond(h.service.getTaskDetail(task.id).activeAssignmentId!, 'decline');
    const declined = h.service.getTaskDetail(task.id);
    expect(declined.task.status).toBe('needs_attention');
    expect(declined.task.attentionReason).toBe('Ana Ruiz declined the offer.');
    expect(declined.task.assigneeId).toBeNull();
    expect(declined.actions).toMatchObject({ retry: true, assign: true, cancel: true });

    h.service.retryRouting(task.id, 'fast_match');
    h.clock.advance(NORMAL_MIN_MS);
    expect(h.service.getTaskDetail(task.id).task.status).toBe('offered');
  });

  it('does not send the task again to a contributor who declined it', () => {
    const h = makeHarness(); // rng 0 always picks the first candidate
    const task = h.service.createTask({ title: 'Ops', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);
    expect(h.service.getTaskDetail(task.id).task.assigneeId).toBe('c-ana');
    h.service.respond(h.service.getTaskDetail(task.id).activeAssignmentId!, 'decline');

    const retried = h.service.retryRouting(task.id, 'fast_match');
    expect(retried.currentAttempt?.candidateCount).toBe(1);
    h.clock.advance(NORMAL_MIN_MS);
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.task.assigneeId).toBe('c-ben');
    expect(detail.events.find((e) => e.message.includes('Skipped 1 contributor'))).toBeDefined();

    h.service.respond(detail.activeAssignmentId!, 'fail');
    h.service.retryRouting(task.id, 'fast_match');
    h.clock.advance(NORMAL_MIN_MS);
    expect(h.service.getTaskDetail(task.id).task.attentionReason).toBe(
      'No match: every contributor with finance expertise already declined or failed this task.',
    );
  });

  it('reopens an accepted assignment that fails before work begins', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Fail', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);
    const id = h.service.getTaskDetail(task.id).activeAssignmentId!;
    h.service.respond(id, 'accept');
    expect(h.service.getTaskDetail(task.id).actions.respond).toEqual(['fail']);
    h.service.respond(id, 'fail');
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.task.status).toBe('needs_attention');
    expect(detail.task.attentionReason).toMatch(/failed before work began/);
  });

  it('reports no match with the reason when nobody has the expertise', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Contract', expertise: 'legal', scenario: 'slow_match' });
    expect(task.currentAttempt?.candidateCount).toBe(0);
    h.clock.advance(NORMAL_MAX_MS);
    const detail = h.service.getTaskDetail(task.id);
    expect(detail.task.status).toBe('needs_attention');
    expect(detail.task.attentionReason).toBe('No match: no contributor has legal expertise.');
  });
});

describe('restart while routing (H3)', () => {
  it('orphans pending attempts and hands the tasks to the operator', () => {
    const h = makeHarness();
    const a = h.service.createTask({ title: 'A', expertise: 'finance', scenario: 'slow_match' });
    const b = h.service.createTask({ title: 'B', expertise: 'healthcare', scenario: 'never_returns' });
    const done = h.service.createTask({ title: 'C', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);

    const next = h.restart();
    expect(next.recoverOnStartup()).toBe(2);
    for (const id of [a.id, b.id]) {
      const detail = next.getTaskDetail(id);
      expect(detail.task.status).toBe('needs_attention');
      expect(detail.task.attentionReason).toMatch(/server restarted while routing attempt #1/);
      expect(detail.attempts[0]?.status).toBe('orphaned');
      expect(detail.events.at(-1)?.type).toBe('attempt_orphaned');
    }
    expect(next.getTaskDetail(done.id).task.status).toBe('offered');
    expect(next.recoverOnStartup()).toBe(0); // idempotent
  });
});

describe('concurrency and invariants (H1, D3)', () => {
  it('routes several tasks at the same time independently', () => {
    // Draws per request: never-return check, then delay and pick if it returns.
    const h = makeHarness({
      rng: sequenceRng([0.1, 0.5, 0, 0, 0.1, 0.5, 0.5, 0.99, 0.5, 0.99, 0.5]),
    });
    const ids = Array.from({ length: 5 }, (_, i) => h.service.createTask({ title: `T${i}`, expertise: 'finance' }).id);
    h.clock.advance(NORMAL_MAX_MS);
    const views = ids.map((id) => h.service.getTaskDetail(id).task);
    expect(views.map((v) => v.status)).toEqual(['routing', 'offered', 'routing', 'offered', 'offered']);
    expect(views.map((v) => v.assigneeId)).toEqual([null, 'c-ana', null, 'c-ben', 'c-ben']);
    expect(views.every((v) => v.currentAttempt?.number === 1)).toBe(true);
  });

  it('enforces one active assignment per task in the database', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'X', expertise: 'finance', scenario: 'fast_match' });
    h.clock.advance(NORMAL_MIN_MS);
    expect(() =>
      h.db
        .prepare(`INSERT INTO assignments (task_id, contributor_id, source, status, created_at) VALUES (?, 'c-ben', 'operator', 'offered', 0)`)
        .run(task.id),
    ).toThrow(/UNIQUE/);
  });

  it('rejects actions that do not fit the current state', () => {
    const h = makeHarness();
    const task = h.service.createTask({ title: 'Y', expertise: 'finance', scenario: 'fast_match' });
    h.service.cancelTask(task.id);
    expect(() => h.service.retryRouting(task.id)).toThrow(DomainError);
    expect(() => h.service.assignManually(task.id, 'c-ana')).toThrow(/Cannot assign/);
    expect(() => h.service.cancelTask(task.id)).toThrow(/Cannot cancel/);
  });

  it('validates input', () => {
    const h = makeHarness();
    expect(() => h.service.createTask({ title: '  ', expertise: 'finance' })).toThrow(/Title is required/);
    expect(() => h.service.createTask({ title: 'Z', expertise: 'astrology' })).toThrow(/Unknown expertise/);
    expect(() => h.service.setSpeed(3)).toThrow(/Speed must be/);
  });
});
