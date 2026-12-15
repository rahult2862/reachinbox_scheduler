import type { SlotReservation } from "../queue/types";

export interface RedisEvalClient {
  eval(script: string, numberOfKeys: number, ...args: string[]): Promise<unknown>;
}

/**
 * Atomically reserves a fixed-UTC-hour quota and a sender-wide start-time slot.
 * Reservation metadata is stored by email ID, so retrying the outbox publish
 * returns the same slot and notification reason without consuming quota twice.
 */
const RESERVE_SLOT_LUA =
  'local existing = redis.call("HMGET", KEYS[1], "at", "reason", "hour")\n' +
  'if existing[1] then return { tonumber(existing[1]), tonumber(existing[2]) or 0, tonumber(existing[3]) or 0 } end\n' +
  'local requestedAt = tonumber(ARGV[1])\n' +
  'local campaignLimit = tonumber(ARGV[2])\n' +
  'local senderLimit = tonumber(ARGV[3])\n' +
  'local minDelayMs = tonumber(ARGV[4])\n' +
  'local nowMs = tonumber(ARGV[5])\n' +
  'local retentionSeconds = tonumber(ARGV[6])\n' +
  'local candidate = requestedAt\n' +
  'local senderNext = tonumber(redis.call("GET", KEYS[2]) or "0")\n' +
  'if senderNext > candidate then candidate = senderNext end\n' +
  'local senderHitHour = 0\n' +
  'local campaignHitHour = 0\n' +
  'for i = 1, 10000 do\n' +
  '  local hourStart = math.floor(candidate / 3600000) * 3600000\n' +
  '  local senderHourKey = KEYS[3] .. ":" .. hourStart\n' +
  '  local campaignHourKey = KEYS[4] .. ":" .. hourStart\n' +
  '  local senderCount = tonumber(redis.call("GET", senderHourKey) or "0")\n' +
  '  local campaignCount = tonumber(redis.call("GET", campaignHourKey) or "0")\n' +
  '  if senderCount < senderLimit and campaignCount < campaignLimit then\n' +
  '    local expires = math.max(retentionSeconds, math.ceil((hourStart + 3600000 - nowMs) / 1000) + retentionSeconds)\n' +
  '    redis.call("INCR", senderHourKey)\n' +
  '    redis.call("EXPIRE", senderHourKey, expires)\n' +
  '    redis.call("INCR", campaignHourKey)\n' +
  '    redis.call("EXPIRE", campaignHourKey, expires)\n' +
  '    redis.call("SET", KEYS[2], candidate + minDelayMs, "EX", expires)\n' +
  '    local reason = 0\n' +
  '    local limitingHour = 0\n' +
  '    if senderHitHour > 0 then reason = 1; limitingHour = senderHitHour\n' +
  '    elseif campaignHitHour > 0 then reason = 2; limitingHour = campaignHitHour end\n' +
  '    redis.call("HSET", KEYS[1], "at", candidate, "reason", reason, "hour", limitingHour)\n' +
  '    redis.call("EXPIRE", KEYS[1], expires)\n' +
  '    return { candidate, reason, limitingHour }\n' +
  '  end\n' +
  '  if senderCount >= senderLimit and senderHitHour == 0 then senderHitHour = hourStart end\n' +
  '  if campaignCount >= campaignLimit and campaignHitHour == 0 then campaignHitHour = hourStart end\n' +
  '  candidate = hourStart + 3600000\n' +
  'end\n' +
  'return redis.error_reply("could not reserve sender slot within 10000 hours")';

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(name + " must be a positive integer");
  }
  return value;
}

export class RedisSenderRateLimiter {
  constructor(
    private readonly redis: RedisEvalClient,
    private readonly keyPrefix = "reachinbox:rate",
    private readonly retentionSeconds = 40 * 24 * 60 * 60,
  ) {}

  async reserve(input: {
    emailId: string;
    senderId: string;
    campaignId: string;
    requestedAt: number;
    campaignHourlyLimit: number;
    senderHourlyLimit: number;
    minDelayMs: number;
    now?: number;
  }): Promise<SlotReservation> {
    const campaignLimit = positiveInteger(input.campaignHourlyLimit, "campaignHourlyLimit");
    const senderLimit = positiveInteger(input.senderHourlyLimit, "senderHourlyLimit");
    const minDelayMs = Math.max(0, Math.floor(input.minDelayMs));
    const now = input.now ?? Date.now();

    // The hash tag keeps all keys for a sender in one Redis Cluster slot.
    const senderTag = "{" + input.senderId + "}";
    const senderBase = this.keyPrefix + ":" + senderTag;
    const reservationKey = senderBase + ":reservation:" + input.emailId;
    const nextKey = senderBase + ":next";
    const senderHourPrefix = senderBase + ":hour";
    const campaignHourPrefix = senderBase + ":campaign:" + input.campaignId + ":hour";

    const raw = await this.redis.eval(
      RESERVE_SLOT_LUA,
      4,
      reservationKey,
      nextKey,
      senderHourPrefix,
      campaignHourPrefix,
      String(Math.floor(input.requestedAt)),
      String(campaignLimit),
      String(senderLimit),
      String(minDelayMs),
      String(now),
      String(this.retentionSeconds),
    );

    if (!Array.isArray(raw) || raw.length < 3) {
      throw new Error("Redis rate limiter returned an invalid reservation");
    }
    const scheduledAt = Number(raw[0]);
    const reasonCode = Number(raw[1]);
    const limitingHourStart = Number(raw[2]);
    if (!Number.isFinite(scheduledAt)) {
      throw new Error("Redis rate limiter returned a non-numeric schedule time");
    }

    const reason =
      reasonCode === 1
        ? "sender-hourly-limit"
        : reasonCode === 2
          ? "campaign-hourly-limit"
          : undefined;

    return {
      scheduledAt,
      deferred: scheduledAt > input.requestedAt,
      reason: reason || (scheduledAt > input.requestedAt ? "sender-spacing" : undefined),
      limitingHourStart: reason ? limitingHourStart : undefined,
    };
  }
}

