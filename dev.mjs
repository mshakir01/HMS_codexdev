#!/usr/bin/env node
/**
 * One command for local development:  npm run dev   (in the hms folder)
 *
 *  1. Creates server/.env with safe local defaults if it doesn't exist.
 *  2. Uses your MongoDB if it's running; otherwise starts a local development database
 *     (mongodb-memory-server, data kept in server/.data) so you don't have to install MongoDB.
 *  3. Seeds the Super Admin and sample clinics the first time.
 *  4. Starts the API (port 4000) and the web app (port 5173), and stops both with Ctrl+C.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.dirname(new URL(import.meta.url).pathname);
const serverDir = path.join(root, 'server');
const webDir = path.join(root, 'web');
const envFile = path.join(serverDir, '.env');
const say = (msg) => console.log(`\x1b[36m[hms]\x1b[0m ${msg}`);
const fail = (msg) => {
  console.error(`\x1b[31m[hms]\x1b[0m ${msg}`);
  process.exit(1);
};

// ---- 0. packages installed? ----
for (const [dir, name] of [
  [serverDir, 'server'],
  [webDir, 'web'],
]) {
  if (!existsSync(path.join(dir, 'node_modules'))) {
    say(`Installing ${name} packages (first run only)…`);
    const r = spawnSync('npm', ['install'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) fail(`npm install failed in ${name}/. Fix the error above and run again.`);
  }
}

// ---- 1. .env ----
if (!existsSync(envFile)) {
  writeFileSync(
    envFile,
    [
      'NODE_ENV=development',
      'PORT=4000',
      'MONGODB_URI=mongodb://127.0.0.1:27017/hms',
      `JWT_SECRET=${randomBytes(32).toString('hex')}`,
      'CLIENT_ORIGIN=http://localhost:5173',
      'PLATFORM_DOMAIN=localhost',
      'SUPER_ADMIN_EMAIL=owner@platform.example',
      'SUPER_ADMIN_PASSWORD=Owner-Pass-2026',
      'SEED_ADMIN_EMAIL=admin@citycare.example',
      'SEED_ADMIN_PASSWORD=HmsDemo-2026',
      '',
    ].join('\n'),
  );
  say('Created server/.env with local development settings.');
}
// A .env copied from .env.example has empty secrets: fill them with local development values.
{
  const fill = { JWT_SECRET: randomBytes(32).toString('hex'), SUPER_ADMIN_EMAIL: 'owner@platform.example', SUPER_ADMIN_PASSWORD: 'Owner-Pass-2026', SEED_ADMIN_PASSWORD: 'HmsDemo-2026', MONGODB_URI: 'mongodb://127.0.0.1:27017/hms' };
  let text = readFileSync(envFile, 'utf8');
  const added = [];
  for (const [k, v] of Object.entries(fill)) {
    const re = new RegExp(`^${k}=[ \\t]*$`, "m");
    if (re.test(text)) (text = text.replace(re, `${k}=${v}`), added.push(k));
    else if (!new RegExp(`^${k}=`, 'm').test(text)) (text += `${text.endsWith('\n') ? '' : '\n'}${k}=${v}\n`, added.push(k));
  }
  if (added.length) (writeFileSync(envFile, text), say(`Filled empty settings in server/.env: ${added.join(', ')}.`));
}
const env = Object.fromEntries(
  readFileSync(envFile, 'utf8')
    .split('\n')
    .filter((l) => /^\s*[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const port = Number(env.PORT || 4000);

// ---- 2. MongoDB ----
const uri = env.MONGODB_URI || 'mongodb://127.0.0.1:27017/hms';
const m = /^mongodb:\/\/(?:[^@/]*@)?([^:/,]+)(?::(\d+))?/.exec(uri);
const reachable = (host, p) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port: p, timeout: 1500 }, () => (s.destroy(), resolve(true)));
    s.on('error', () => resolve(false));
    s.on('timeout', () => (s.destroy(), resolve(false)));
  });
let memoryDb = null;
if (m && !(await reachable(m[1], Number(m[2] || 27017)))) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(m[1])) fail(`Can't reach MongoDB at ${m[1]}:${m[2] || 27017}. Check MONGODB_URI in server/.env.`);
  say('MongoDB is not running, so a local development database is being started (first time: downloads MongoDB, about 1 minute)…');
  const require = createRequire(path.join(serverDir, 'package.json'));
  let MongoMemoryServer;
  try {
    ({ MongoMemoryServer } = require('mongodb-memory-server'));
  } catch {
    fail('Install MongoDB (brew install mongodb-community, then brew services start mongodb-community), or run "npm install" in server/ to get the development database.');
  }
  const dbPath = path.join(serverDir, '.data', 'db');
  mkdirSync(dbPath, { recursive: true });
  try {
    memoryDb = await MongoMemoryServer.create({ instance: { port: Number(m[2] || 27017), dbPath, storageEngine: 'wiredTiger' } });
  } catch (e) {
    fail(`Couldn't start the development database: ${e.message}\nInstall MongoDB instead: brew install mongodb-community && brew services start mongodb-community`);
  }
  say(`Development database running (data kept in server/.data).`);
} else if (m) say(`Using MongoDB at ${m[1]}:${m[2] || 27017}.`);

// ---- 3. seed (safe to repeat: only creates what's missing) ----
const seed = spawnSync(process.execPath, ['--env-file=.env', 'src/seed.js'], { cwd: serverDir, stdio: 'inherit' });
if (seed.status !== 0) fail('Seeding failed; see the message above.');

// ---- 4. API + web ----
const children = [];
const run = (name, color, cmd, args, cwd) => {
  const c = spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: '1' }, shell: process.platform === 'win32' });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) out.write(tag + l + '\n');
    });
  };
  pipe(c.stdout, process.stdout);
  pipe(c.stderr, process.stderr);
  c.on('exit', (code) => {
    if (!stopping) {
      console.error(`${tag}stopped (exit code ${code}). See the lines above for the reason.`);
      stop(1);
    }
  });
  children.push(c);
};
let stopping = false;
async function stop(code = 0) {
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  await memoryDb?.stop({ doCleanup: false });
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

run('api', 35, process.execPath, ['--env-file=.env', '--watch', 'src/index.js'], serverDir);
run('web', 32, 'npx', ['vite', '--port', '5173', '--strictPort'], webDir);

// Wait for the API, then print where to go.
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`);
    if (r.ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 500));
}
say(`Ready.
   Super Admin    http://localhost:5173/super-admin/login   ${env.SUPER_ADMIN_EMAIL} / ${env.SUPER_ADMIN_PASSWORD}
   City Care      http://citycare.localhost:5173/login       ${env.SEED_ADMIN_EMAIL} / ${env.SEED_ADMIN_PASSWORD}
   Website        http://citycare.localhost:5173/
   Press Ctrl+C to stop.`);
