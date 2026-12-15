import { UnrecoverableError, Worker, type WorkerOptions } from "bullmq";
import {
  EMAIL_QUEUE_NAME,
  SEND_EMAIL_JOB_NAME,
  consoleLogger,
  type EmailTransport,
  type Logger,
  type SendEmailJobData,
} from "../queue/types";
import type { RedisConnectionOptions } from "../queue/emailQueue";

export type SendClaimResult = "claimed" | "already-sent" | "terminal" | "busy";

export interface EmailMessageRepository {
  /**
   * Atomically moves scheduled to sending and records a lease. A stale sending
   * lease may be reclaimed after a worker crash. Already-sent/terminal rows
   * must never be sent again.
   */
  claimForSend(
    emailId: string,
    jobId: string,
    now: number,
    leaseMs: number,
  ): Promise<SendClaimResult>;

  markSent(input: {
    emailId: string;
    providerMessageId: string | null;
    sentAt: number;
  }): Promise<void>;

  /**
   * Sets scheduled for retryable errors or failed for the last attempt,
   * increments attemptCount, and stores a sanitized error.
   */
  recordSendFailure(input: {
    emailId: string;
    error: string;
    failedAt: number;
    willRetry: boolean;
  }): Promise<void>;

  /**
   * Records that SMTP accepted the message but the sent-state write failed.
   * The worker must not blindly retry this ambiguous external side effect.
   */
  markDeliveryUnknown(input: {
    emailId: string;
    error: string;
    occurredAt: number;
  }): Promise<void>;

  /** Conditional finalization for jobs that exhausted retries or stalled. */
  markFinalFailure(input: {
    emailId: string;
    error: string;
    failedAt: number;
  }): Promise<void>;
}

export interface EmailWorkerConfig {
  concurrency: number;
  sendingLeaseMs: number;
  defaultAttempts: number;
  queueName?: string;
  logger?: Logger;
}

export function emailWorkerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EmailWorkerConfig {
  const concurrency = Number(env.EMAIL_WORKER_CONCURRENCY || 5);
  const defaultAttempts = Number(env.EMAIL_JOB_ATTEMPTS || 5);
  const sendingLeaseMs = Number(env.EMAIL_SENDING_LEASE_MS || 120_000);

  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("EMAIL_WORKER_CONCURRENCY must be a positive integer");
  }
  if (!Number.isInteger(defaultAttempts) || defaultAttempts < 1) {
    throw new Error("EMAIL_JOB_ATTEMPTS must be a positive integer");
  }
  if (!Number.isInteger(sendingLeaseMs) || sendingLeaseMs < 1_000) {
    throw new Error("EMAIL_SENDING_LEASE_MS must be at least 1000");
  }

  return { concurrency, defaultAttempts, sendingLeaseMs };
}

export function createEmailWorker(
  connection: RedisConnectionOptions,
  repository: EmailMessageRepository,
  transport: EmailTransport,
  config: EmailWorkerConfig,
): Worker<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME> {
  const logger = config.logger ?? consoleLogger;
  const queueName = config.queueName ?? EMAIL_QUEUE_NAME;

  const worker = new Worker<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME>(
    queueName,
    async (job) => {
      const claim = await repository.claimForSend(
        job.data.emailId,
        job.id || "email-" + job.data.emailId,
        Date.now(),
        config.sendingLeaseMs,
      );

      if (claim === "already-sent" || claim === "terminal") {
        logger.info("Skipping an email that is already terminal", {
          emailId: job.data.emailId,
          claim,
        });
        return;
      }
      if (claim === "busy") {
        throw new Error("Email is held by another live send lease");
      }

      const attempts = Math.max(1, Number(job.opts.attempts ?? config.defaultAttempts));
      const willRetry = job.attemptsMade + 1 < attempts;
      let smtpAccepted = false;

      try {
        const result = await transport.send(job.data);
        smtpAccepted = true;
        await repository.markSent({
          emailId: job.data.emailId,
          providerMessageId: result.providerMessageId ?? null,
          sentAt: Date.now(),
        });
      } catch (error) {
        const message = safeError(error);

        if (smtpAccepted) {
          // SMTP accepted the message. Retrying could duplicate it if the DB
          // write failed, so record an explicit ambiguous outcome and stop.
          try {
            await repository.markDeliveryUnknown({
              emailId: job.data.emailId,
              error: "SMTP accepted; sent-state persistence failed: " + message,
              occurredAt: Date.now(),
            });
          } catch (stateError) {
            logger.error("Could not persist ambiguous SMTP delivery outcome", {
              emailId: job.data.emailId,
              error: safeError(stateError),
            });
          }
          throw new UnrecoverableError(
            "SMTP accepted the message but delivery state is ambiguous; retry suppressed",
          );
        }

        const permanent = isPermanentTransportError(error);

        await repository.recordSendFailure({
          emailId: job.data.emailId,
          error: message,
          failedAt: Date.now(),
          willRetry: willRetry && !permanent,
        });
        if (permanent) {
          throw new UnrecoverableError(message);
        }
        throw error instanceof Error ? error : new Error(message);
      }
    },
    {
      connection: connection as WorkerOptions["connection"],
      concurrency: config.concurrency,
    },
  );

  worker.on("failed", async (job, error) => {
    if (!job) return;
    const attempts = Math.max(1, Number(job.opts.attempts ?? config.defaultAttempts));
    if (job.attemptsMade < attempts) return;

    try {
      await repository.markFinalFailure({
        emailId: job.data.emailId,
        error: safeError(error),
        failedAt: Date.now(),
      });
    } catch (stateError) {
      logger.error("Could not persist final email failure", {
        emailId: job.data.emailId,
        error: safeError(stateError),
      });
    }
  });

  worker.on("error", (error) => {
    logger.error("BullMQ email worker error", { error: safeError(error) });
  });

  return worker;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

function isPermanentTransportError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "permanent" in error &&
    (error as { permanent?: unknown }).permanent === true
  );
}
