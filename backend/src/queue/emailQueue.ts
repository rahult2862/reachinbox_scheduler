import { Queue, type QueueOptions, type JobsOptions } from "bullmq";
import { EMAIL_QUEUE_NAME, SEND_EMAIL_JOB_NAME, type SendEmailJobData } from "./types";

export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
  maxRetriesPerRequest: null;
}

export function redisConnectionFromEnv(env: NodeJS.ProcessEnv = process.env): RedisConnectionOptions {
  const redisUrl = env.REDIS_URL;
  if (redisUrl) {
    const parsed = new URL(redisUrl);
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      db: parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : undefined,
      tls: parsed.protocol === "rediss:" ? {} : undefined,
      maxRetriesPerRequest: null,
    };
  }

  return {
    host: env.REDIS_HOST || "127.0.0.1",
    port: Number(env.REDIS_PORT || 6379),
    username: env.REDIS_USERNAME || undefined,
    password: env.REDIS_PASSWORD || undefined,
    db: env.REDIS_DB === undefined ? undefined : Number(env.REDIS_DB),
    maxRetriesPerRequest: null,
  };
}

export function createEmailQueue(
  connection: RedisConnectionOptions,
  queueName = EMAIL_QUEUE_NAME,
): Queue<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME> {
  const defaultJobOptions: JobsOptions = {
    attempts: Number(process.env.EMAIL_JOB_ATTEMPTS || 5),
    backoff: { type: "exponential", delay: Number(process.env.EMAIL_RETRY_BASE_DELAY_MS || 1_000) },
    removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10_000 },
    removeOnFail: { age: 30 * 24 * 60 * 60 },
  };

  return new Queue<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME>(queueName, {
    connection: connection as QueueOptions["connection"],
    defaultJobOptions,
  });
}

export async function enqueueEmail(
  queue: Queue<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME>,
  email: SendEmailJobData,
): Promise<string> {
  const job = await queue.add(SEND_EMAIL_JOB_NAME, email, {
    jobId: "email-" + email.emailId,
    delay: Math.max(0, email.scheduledAt - Date.now()),
  });
  return job.id || "email-" + email.emailId;
}
