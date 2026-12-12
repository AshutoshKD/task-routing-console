import { FakeClock, type Rng, sequenceRng } from '../src/clock';
import { openDb, type DB } from '../src/db';
import { SimulatedRoutingEngine } from '../src/engine';
import { RoutingService } from '../src/service';

export const CONTRIBUTORS = [
  { id: 'c-ana', name: 'Ana Ruiz', expertise: ['finance'] },
  { id: 'c-ben', name: 'Ben Okafor', expertise: ['finance', 'data_analysis'] },
  { id: 'c-chen', name: 'Chen Wei', expertise: ['healthcare'] },
  { id: 'c-gus', name: 'Gus Lindqvist', expertise: ['operations'] },
];

export interface Harness {
  db: DB;
  clock: FakeClock;
  service: RoutingService;
  /** Starts a new service on the same database, the same as a process restart. */
  restart(): RoutingService;
  events(taskId: number): string[];
}

export function makeHarness(options: { rng?: Rng; db?: DB } = {}): Harness {
  const db = options.db ?? openDb(':memory:');
  const insert = db.prepare(`INSERT OR IGNORE INTO contributors (id, name, expertise) VALUES (?, ?, ?)`);
  for (const c of CONTRIBUTORS) insert.run(c.id, c.name, JSON.stringify(c.expertise));
  const clock = new FakeClock();
  const rng = options.rng ?? sequenceRng([0]);
  const build = (c: FakeClock) => {
    let svc: RoutingService;
    const engine = new SimulatedRoutingEngine(c, rng, () => svc.getSpeed());
    svc = new RoutingService(db, c, engine);
    return svc;
  };
  const service = build(clock);
  return {
    db,
    clock,
    service,
    // The new process has a new clock: timers from the old process are gone.
    restart: () => {
      const next = new FakeClock(clock.now());
      return build(next);
    },
    events: (taskId) => service.getTaskDetail(taskId).events.map((e) => e.type),
  };
}
