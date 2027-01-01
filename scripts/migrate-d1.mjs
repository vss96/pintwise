#!/usr/bin/env node
/**
 * Applies pending SQL migrations from migrations/*.sql to D1 and records them
 * in schema_migrations so reruns are safe.
 *
 * Usage: node scripts/migrate-d1.mjs [--local]
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');
const wranglerBin = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler'
);

function wrangler(args) {
  return execFileSync(wranglerBin, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
}

function d1Args(extra) {
  return ['d1', 'execute', 'pintwise', local ? '--local' : '--remote', ...extra];
}

function query(sql) {
  const output = wrangler(d1Args(['--json', '--command', sql]));
  const parsed = JSON.parse(output);
  return parsed[0]?.results ?? [];
}

function executeFile(file) {
  wrangler(d1Args([`--file=${file}`]));
}

function escapeSql(value) {
  return String(value).replace(/'/g, "''");
}

try {
  query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'
  );
  const applied = new Set(
    query('SELECT name FROM schema_migrations').map(row => row.name)
  );

  const migrationsDir = path.join(root, 'migrations');
  const files = readdirSync(migrationsDir)
    .filter(file => file.endsWith('.sql'))
    .sort();

  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const fullPath = path.join(migrationsDir, file);
    const sql = readFileSync(fullPath, 'utf8');

    // Optional guard for ADD COLUMN migrations on databases created from a
    // newer schema.sql that already includes the column.
    const existing = sql.match(
      /--\s*existing-column:\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/
    );
    let alreadyPresent = false;
    if (existing) {
      const [, table, column] = existing;
      const columns = query(`PRAGMA table_info(${table})`);
      alreadyPresent = columns.some(col => col.name === column);
    }

    if (alreadyPresent) {
      console.log(`Migration ${file}: column already exists, recording as applied.`);
    } else {
      console.log(`Applying migration ${file}...`);
      executeFile(fullPath);
    }

    query(
      `INSERT OR REPLACE INTO schema_migrations (name, applied_at) VALUES ('${escapeSql(file)}', '${new Date().toISOString()}')`
    );
    count++;
  }

  console.log(
    count === 0 ? 'No pending migrations.' : `Applied ${count} migration(s).`
  );
} catch (err) {
  console.error('Migration failed:', err.stderr?.toString().trim() || err.message);
  process.exit(1);
}
