import { buildApp } from './app';
import { systemClock } from './clock';
import { openDb } from './db';
import { SimulatedRoutingEngine } from './engine';
import { seedIfEmpty } from './seed';
import { RoutingService } from './service';

const DB_FILE = process.env.DB_FILE ?? 'data/app.db';
const PORT = Number(process.env.PORT ?? 3001);

const db = openDb(DB_FILE);
const engine = new SimulatedRoutingEngine(systemClock, Math.random, () => service.getSpeed());
const service = new RoutingService(db, systemClock, engine);

const orphaned = service.recoverOnStartup();
if (orphaned > 0) console.log(`Startup recovery: ${orphaned} pending routing attempt(s) marked as orphaned.`);
if (seedIfEmpty(db, Date.now())) console.log('Seeded contributors and sample tasks.');

const app = buildApp(service);
app
  .listen({ port: PORT, host: '127.0.0.1' })
  .then(() => console.log(`API listening on http://127.0.0.1:${PORT}`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().finally(() => {
      db.close();
      process.exit(0);
    });
  });
}
