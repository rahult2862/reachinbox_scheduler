const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export interface RecipientParseResult {
  accepted: string[];
  rejected: string[];
  duplicateCount: number;
}

function unwrapToken(token: string): string {
  let value = token.trim();
  const opens = new Set(['"', "'", "<", "(", "["]);
  const closes = new Set(['"', "'", ">", ")", "]"]);
  while (value.length > 1 && opens.has(value[0]) && closes.has(value[value.length - 1])) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function candidates(text: string): string[] {
  return text
    .replace(/^\uFEFF/, "")
    .split(/[\s,;]+/)
    .map((token) => unwrapToken(token))
    .filter((token) => token.length > 0 && token.includes("@"));
}

export function parseRecipients(text: string): RecipientParseResult {
  const accepted: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;

  for (const token of candidates(text)) {
    const normalized = token.toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      rejected.push(token);
      continue;
    }
    if (seen.has(normalized)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(normalized);
    accepted.push(normalized);
  }

  return { accepted, rejected, duplicateCount };
}

export function submissionFingerprint(input: {
  senderId: string;
  subject: string;
  body: string;
  recipients: string[];
  startAt: string;
  delayBetweenEmailsMs: number;
  hourlyLimit: number;
}): string {
  return JSON.stringify({
    senderId: input.senderId,
    subject: input.subject,
    body: input.body,
    recipients: [...input.recipients].sort(),
    startAt: input.startAt,
    delayBetweenEmailsMs: input.delayBetweenEmailsMs,
    hourlyLimit: input.hourlyLimit,
  });
}
