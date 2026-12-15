import type { Queue } from "bullmq";
import type { RedisSenderRateLimiter } from "../rate-limit/RedisSenderRateLimiter";
import { SEND_EMAIL_JOB_NAME, type ScheduleOutboxEvent, type SendEmailJobData } from "./types";
import { enqueueEmail } from "./emailQueue";

export interface ScheduleOutboxRepository {
  /** Claims pending schedule events in requested-time order using a DB lease/SKIP LOCKED. */
  claimPendingScheduleEvents(limit: number, leaseMs: number): Promise<ScheduleOutboxEvent[]>;
  /** Persists the reserved time on the email row. Safe to repeat with the same time. */
  setReservedSchedule(emailId: string, scheduledAt: number): Promise<void>;
  /** Marks the outbox event published after Queue.add succeeds. Safe to repeat. */
  markScheduleEventPublished(eventId: string, bullJobId: string, publishedAt: number): Promise<void>;
  /** Makes the outbox event claimable again and records a safe error summary. */
  releaseScheduleEvent(eventId: string, error: string): Promise<void>;
  /** Creates one notification outbox event per sender and UTC hour; uniqueness is enforced by storage. */
  enqueueSenderLimitNotificationOnce(input: {
    senderId: string;
    campaignId: string;
    limitingHourStart: number;
  }): Promise<void>;
}

export interface DispatcherOptions {
  batchSize?: number;
  leaseMs?: number;
  idlePollMs?: number;
  minSenderSpacingMs: number;
  defaultSenderHourlyLimit: number;
  onError?: (error: unknown, event?: ScheduleOutboxEvent) => void;
}

export async function dispatchScheduleEvent(
  event: ScheduleOutboxEvent,
  deps: {
    queue: Queue<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME>;
    repository: ScheduleOutboxRepository;
    limiter: RedisSenderRateLimiter;
    options: DispatcherOptions;
  },
): Promise<void> {
  const email = event.email;
  const reservation = await deps.limiter.reserve({
    emailId: email.emailId,
    senderId: email.senderId,
    campaignId: email.campaignId,
    requestedAt: email.requestedAt,
    campaignHourlyLimit: email.campaignHourlyLimit,
    senderHourlyLimit: Math.min(
      email.senderHourlyLimit || deps.options.defaultSenderHourlyLimit,
      deps.options.defaultSenderHourlyLimit,
    ),
    minDelayMs: Math.max(email.delayBetweenEmailsMs, deps.options.minSenderSpacingMs),
  });

  const scheduledEmail = { ...email, scheduledAt: reservation.scheduledAt };

  // A failed publish is replay-safe: the Redis reservation is keyed by emailId
  // and the BullMQ jobId is stable, so retries do not spend another slot/job.
  await deps.repository.setReservedSchedule(email.emailId, reservation.scheduledAt);
  const bullJobId = await enqueueEmail(deps.queue, scheduledEmail);

  if (
    reservation.reason === "sender-hourly-limit" &&
    reservation.limitingHourStart !== undefined
  ) {
    await deps.repository.enqueueSenderLimitNotificationOnce({
      senderId: email.senderId,
      campaignId: email.campaignId,
      limitingHourStart: reservation.limitingHourStart,
    });
  }

  await deps.repository.markScheduleEventPublished(event.id, bullJobId, Date.now());
}

export async function runOutboxDispatcher(
  deps: {
    queue: Queue<SendEmailJobData, void, typeof SEND_EMAIL_JOB_NAME>;
    repository: ScheduleOutboxRepository;
    limiter: RedisSenderRateLimiter;
    options: DispatcherOptions;
  },
  signal: AbortSignal,
): Promise<void> {
  const batchSize = deps.options.batchSize ?? 100;
  const leaseMs = deps.options.leaseMs ?? 30_000;
  const idlePollMs = deps.options.idlePollMs ?? 500;

  while (!signal.aborted) {
    let events: ScheduleOutboxEvent[] = [];
    try {
      events = await deps.repository.claimPendingScheduleEvents(batchSize, leaseMs);
    } catch (error) {
      deps.options.onError?.(error);
    }

    if (events.length === 0) {
      await wait(idlePollMs, signal);
      continue;
    }

    for (const event of events) {
      if (signal.aborted) break;
      try {
        await dispatchScheduleEvent(event, deps);
      } catch (error) {
        deps.options.onError?.(error, event);
        await deps.repository
          .releaseScheduleEvent(event.id, safeError(error))
          .catch((releaseError) => deps.options.onError?.(releaseError, event));
      }
    }
  }
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}


