import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { applyMigrations } from './migrations';

const envPath = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../.env')].find(existsSync);
if (envPath) dotenv.config({ path: envPath });

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await applyMigrations(pool);
    console.info('Database migration 001_initial applied.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Database migration failed:', error);
  process.exitCode = 1;
});
