import { config } from './config.js';
import { connectDb, disconnectDb } from './db.js';
import { createApp } from './app.js';
import { startTrialScheduler } from './services/trial.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Listen first, then connect: some hosts (Hostinger Node.js hosting) stop an app that hasn't
// called listen() within a few seconds. Requests that arrive before the database is ready wait
// for it (Mongoose queues them), so nothing is lost.
const app = createApp();
const server = app.listen(config.PORT, () => {
  console.log(`HMS API listening on http://localhost:${config.PORT}`);
});

const safeUri = config.MONGODB_URI.replace(/\/\/[^@]*@/, '//***@');

try {
  await connectDb(config.MONGODB_URI);
} catch (e) {
  console.error(`Could not connect to MongoDB at ${safeUri}\n  ${e.message}\nCheck MONGODB_URI (and, on Atlas, Network Access).`);
  process.exit(1);
}

// Free trials: reminders, expiry and deleting old trial data, every 10 minutes.
startTrialScheduler();

// Hosting without a terminal: SEED_ON_START=admin creates the Super Admin on first start;
// SEED_ON_START=sample also loads the two demo clinics (staging only). Runs in the background
// after the server is up; the seed script skips anything that already exists.
if (['admin', 'sample'].includes(process.env.SEED_ON_START)) {
  const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const child = spawn(process.execPath, ['src/seed.js', process.env.SEED_ON_START === 'admin' ? '--admin' : '--sample'], { cwd: serverDir, env: process.env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => console.log(`Seed (${process.env.SEED_ON_START}) ${code ? 'failed' : 'done'}: ${out.trim().split('\n').slice(-4).join(' | ').slice(0, 800)}`));
}

async function shutdown(signal) {
  console.log(`${signal} received, shutting down…`);
  server.close(async () => {
    await disconnectDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
