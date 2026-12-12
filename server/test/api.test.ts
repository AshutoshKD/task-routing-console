import { describe, expect, it } from 'vitest';
import type { StateView, TaskDetail, TaskView } from '../../shared/types';
import { buildApp } from '../src/app';
import { openDb } from '../src/db';
import { LATE_REPLY_MS, NORMAL_MIN_MS } from '../src/engine';
import { seedIfEmpty } from '../src/seed';
import { OVERDUE_AFTER_MS } from '../src/service';
import { makeHarness } from './helpers';

function setup() {
  const h = makeHarness();
  const app = buildApp(h.service);
  const call = async <T>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload });
    return { status: res.statusCode, body: res.json() as T };
  };
  return { h, app, call };
}

describe('HTTP API', () => {
  it('runs the full flow: create, overdue, manual assign, late reply ignored, accept', async () => {
    const { h, call } = setup();
    const created = await call<TaskView>('POST', '/api/tasks', {
      title: 'Clinical data audit',
      expertise: 'finance',
      priority: 'high',
      scenario: 'late_reply',
    });
    expect(created.status).toBe(201);
    const id = created.body.id;

    h.clock.advance(OVERDUE_AFTER_MS + 1);
    const state = await call<StateView>('GET', '/api/state');
    expect(state.body.counts.overdue).toBe(1);
    expect(state.body.tasks[0]).toMatchObject({ id, overdue: true, status: 'routing' });

    const assigned = await call<TaskView>('POST', `/api/tasks/${id}/assign`, { contributorId: 'c-ben' });
    expect(assigned.body).toMatchObject({ status: 'offered', assigneeId: 'c-ben' });

    h.clock.advance(LATE_REPLY_MS);
    const detail = await call<TaskDetail>('GET', `/api/tasks/${id}`);
    expect(detail.body.task.assigneeId).toBe('c-ben');
    expect(detail.body.events.at(-1)?.type).toBe('engine_reply_ignored');

    const accepted = await call<TaskView>('POST', `/api/assignments/${detail.body.activeAssignmentId}/respond`, {
      response: 'accept',
    });
    expect(accepted.body.status).toBe('assigned');
  });

  it('supports retry and cancel', async () => {
    const { h, call } = setup();
    const { body: task } = await call<TaskView>('POST', '/api/tasks', { title: 'Retry me', expertise: 'finance', scenario: 'never_returns' });
    const retried = await call<TaskView>('POST', `/api/tasks/${task.id}/retry`, { scenario: 'fast_match' });
    expect(retried.body.currentAttempt?.number).toBe(2);
    h.clock.advance(NORMAL_MIN_MS);
    const cancelled = await call<TaskView>('POST', `/api/tasks/${task.id}/cancel`);
    expect(cancelled.body.status).toBe('cancelled');
  });

  it('returns 409 for an action that does not fit the state, with a clear message', async () => {
    const { call } = setup();
    const { body: task } = await call<TaskView>('POST', '/api/tasks', { title: 'Done', expertise: 'finance' });
    await call('POST', `/api/tasks/${task.id}/cancel`);
    const res = await call<{ error: string }>('POST', `/api/tasks/${task.id}/retry`, {});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Cannot retry routing while the task is cancelled/);
  });

  it('returns 400 for invalid input and 404 for unknown ids', async () => {
    const { call } = setup();
    expect((await call('POST', '/api/tasks', { title: 'x', expertise: 'astrology' })).status).toBe(400);
    expect((await call('POST', '/api/tasks', { title: '   ', expertise: 'finance' })).status).toBe(400);
    expect((await call('POST', '/api/tasks', { expertise: 'finance' })).status).toBe(400);
    expect((await call('GET', '/api/tasks/999')).status).toBe(404);
    expect((await call('POST', '/api/tasks/1/assign', { contributorId: 'nobody' })).status).toBe(404);
    expect((await call('PUT', '/api/settings', { speed: 2 })).status).toBe(400);
  });

  it('changes the demo speed', async () => {
    const { call } = setup();
    const res = await call<{ speed: number; overdueAfterMs: number }>('PUT', '/api/settings', { speed: 5 });
    expect(res.body).toEqual({ speed: 5, overdueAfterMs: OVERDUE_AFTER_MS / 5 });
  });
});

describe('seed', () => {
  it('creates contributors and tasks with consistent history, once', () => {
    const db = openDb(':memory:');
    expect(seedIfEmpty(db, Date.now())).toBe(true);
    expect(seedIfEmpty(db, Date.now())).toBe(false);
    const h = makeHarness({ db });
    const tasks = h.service.listTasks();
    expect(tasks).toHaveLength(6);
    expect(new Set(tasks.map((t) => t.status))).toEqual(new Set(['assigned', 'needs_attention', 'offered', 'cancelled']));
    expect(h.service.listContributors()).toHaveLength(8);
    for (const t of tasks) expect(h.service.getTaskDetail(t.id).events.length).toBeGreaterThan(2);
  });
});
