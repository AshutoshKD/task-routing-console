// Seed data. History is built through the real service (with a manual clock and an
// engine that never sends), so every seeded task has a consistent event timeline.

import { FakeClock } from './clock';
import type { DB } from './db';
import type { RoutingEngineLike } from './engine';
import { RoutingService } from './service';

const CONTRIBUTORS: { id: string; name: string; expertise: string[] }[] = [
  { id: 'c-ana', name: 'Ana Ruiz', expertise: ['finance'] },
  { id: 'c-ben', name: 'Ben Okafor', expertise: ['finance', 'data_analysis'] },
  { id: 'c-chen', name: 'Chen Wei', expertise: ['healthcare'] },
  { id: 'c-dana', name: 'Dana Patel', expertise: ['healthcare', 'operations'] },
  { id: 'c-eli', name: 'Eli Novak', expertise: ['data_analysis'] },
  { id: 'c-farah', name: 'Farah Haddad', expertise: ['data_analysis', 'finance'] },
  { id: 'c-gus', name: 'Gus Lindqvist', expertise: ['operations'] },
  { id: 'c-hana', name: 'Hana Sato', expertise: ['operations', 'healthcare'] },
  // Nobody has "legal" expertise, so a legal task gives a real "no match".
];

const silentEngine: RoutingEngineLike = { send: () => {} };

export function seedIfEmpty(db: DB, now: number): boolean {
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM contributors`).get() as { n: number };
  if (n > 0) return false;

  const insert = db.prepare(`INSERT INTO contributors (id, name, expertise) VALUES (?, ?, ?)`);
  for (const c of CONTRIBUTORS) insert.run(c.id, c.name, JSON.stringify(c.expertise));

  const clock = new FakeClock(now - 55 * 60_000);
  const svc = new RoutingService(db, clock, silentEngine);
  const attemptOf = (taskId: number) => svc.getTaskDetail(taskId).task.currentAttempt!.id;
  const activeOf = (taskId: number) => svc.getTaskDetail(taskId).activeAssignmentId!;

  // 1. Routine: matched and accepted.
  const t1 = svc.createTask({ title: 'Q3 revenue variance review', expertise: 'finance' }).id;
  clock.advance(11_000);
  svc.handleEngineReply(attemptOf(t1), { kind: 'match', contributorId: 'c-ana' });
  clock.advance(4 * 60_000);
  svc.respond(activeOf(t1), 'accept');

  // 2. Declined, then routed again and accepted.
  clock.advance(6 * 60_000);
  const t2 = svc.createTask({ title: 'Warehouse shift schedule', expertise: 'operations' }).id;
  clock.advance(8_000);
  svc.handleEngineReply(attemptOf(t2), { kind: 'match', contributorId: 'c-gus' });
  clock.advance(2 * 60_000);
  svc.respond(activeOf(t2), 'decline');
  clock.advance(60_000);
  svc.retryRouting(t2);
  clock.advance(14_000);
  svc.handleEngineReply(attemptOf(t2), { kind: 'match', contributorId: 'c-dana' });
  clock.advance(3 * 60_000);
  svc.respond(activeOf(t2), 'accept');

  // 3. No contributor has the expertise: needs attention.
  clock.advance(5 * 60_000);
  const t3 = svc.createTask({ title: 'Supplier contract clause check', expertise: 'legal' }).id;
  clock.advance(9_000);
  svc.handleEngineReply(attemptOf(t3), { kind: 'no_match' });

  // 4. Declined, waiting for a decision.
  clock.advance(7 * 60_000);
  const t4 = svc.createTask({ title: 'Churn dashboard refresh', expertise: 'data_analysis' }).id;
  clock.advance(16_000);
  svc.handleEngineReply(attemptOf(t4), { kind: 'match', contributorId: 'c-eli' });
  clock.advance(5 * 60_000);
  svc.respond(activeOf(t4), 'decline');

  // 5. High priority, offered, waiting for the contributor.
  clock.advance(8 * 60_000);
  const t5 = svc.createTask({ title: 'Patient intake form audit', expertise: 'healthcare', priority: 'high' }).id;
  clock.advance(7_000);
  svc.handleEngineReply(attemptOf(t5), { kind: 'match', contributorId: 'c-chen' });

  // 6. Cancelled by the operator.
  clock.advance(3 * 60_000);
  const t6 = svc.createTask({ title: 'Duplicate vendor cleanup', expertise: 'finance' }).id;
  clock.advance(12_000);
  svc.handleEngineReply(attemptOf(t6), { kind: 'match', contributorId: 'c-farah' });
  clock.advance(60_000);
  svc.cancelTask(t6);

  return true;
}
