import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';

export async function applyMigrations(pool: Pool): Promise<void> {
  const candidates = [
    resolve(process.cwd(), 'src/db/migrations/001_initial.sql'),
    resolve(__dirname, 'migrations/001_initial.sql'),
    resolve(__dirname, '../db/migrations/001_initial.sql'),
  ];
  const migrationFile = candidates.find((path) => existsSync(path));
  if (!migrationFile) throw new Error('Could not locate database migration 001_initial.sql.');
  await pool.query(await readFile(migrationFile, 'utf8'));
  await pool.query("INSERT INTO schema_migrations(version) VALUES ('001_initial') ON CONFLICT (version) DO NOTHING");
}
