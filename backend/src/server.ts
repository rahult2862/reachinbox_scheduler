import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import IORedis from 'ioredis';
import { createApp } from './app';
import { applyMigrations } from './db/migrations';
import { AesGcmSecretCipher } from './security/secretCipher';

const envPaths = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../.env')];
const envPath = envPaths.find((path) => existsSync(path));
if (envPath) dotenv.config({ path: envPath });

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  if (!databaseUrl) throw new Error('DATABASE_URL is required. Copy the root .env.example to .env first.');
  if (!process.env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is required to protect stored SMTP and Slack credentials.');
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 16) {
    throw new Error('SESSION_SECRET must be at least 16 characters.');
  }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    throw new Error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable required Google sign-in.');
  }

  const pool = new Pool({ connectionString: databaseUrl, max: Number(process.env.PG_POOL_SIZE || 15) });
  const redis = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  let runtime: ReturnType<typeof createApp> | undefined;
  try {
    await pool.query('SELECT 1');
    await redis.ping();
    await applyMigrations(pool);
    runtime = createApp({ pool, redis, cipher: new AesGcmSecretCipher(process.env.ENCRYPTION_KEY) });
    const port = Number(process.env.PORT || 4000);
    const server = runtime.app.listen(port, () => console.info(`ReachInbox API listening on http://localhost:${port}`));

    let closing = false;
    const shutdown = async (signal: string) => {
      if (closing) return;
      closing = true;
      console.info(`Received ${signal}; shutting down gracefully.`);
      server.close();
      await runtime?.close();
      await Promise.allSettled([redis.quit(), pool.end()]);
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown('SIGINT'));
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (error) {
    await Promise.allSettled([runtime?.close(), redis.quit(), pool.end()]);
    throw error;
  }
}

main().catch((error) => {
  console.error('Could not start ReachInbox API:', error);
  process.exitCode = 1;
});
