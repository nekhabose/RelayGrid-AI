import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { createPool } from './client';

/**
 * Minimal forward-only SQL migrator. Applies every file in ./migrations in
 * lexical order exactly once, tracked in a `schema_migrations` table. Production
 * would use a full migration tool; this keeps the project dependency-light while
 * remaining idempotent and safe to re-run. Exported so tests and the deploy
 * migration-gate (Workstream G0.4) can run it programmatically.
 */
export async function runMigrations(
  pool: Pool,
  log: (msg: string) => void = () => {},
): Promise<void> {
  const dir = join(__dirname, '..', 'migrations');
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const { rows } = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (rows.length > 0) {
      log(`skip   ${file} (already applied)`);
      continue;
    }
    const sql = readFileSync(join(dir, file), 'utf8');
    await pool.query('BEGIN');
    try {
      await pool.query(sql);
      await pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await pool.query('COMMIT');
      log(`apply  ${file}`);
    } catch (err) {
      await pool.query('ROLLBACK');
      throw err;
    }
  }
  log('migrations complete');
}

async function main(): Promise<void> {
  const pool = createPool();
  try {
    await runMigrations(pool, (msg) => console.log(msg));
  } finally {
    await pool.end();
  }
}

// Run as a CLI only when invoked directly (not when imported by a test).
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
