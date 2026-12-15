const PERMANENT_SMTP_CODES = new Set([500, 501, 502, 503, 504, 535, 550, 551, 552, 553, 554]);
const TRANSIENT_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKET',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
]);

export interface ClassifiedSmtpError {
  permanent: boolean;
  code: string;
  smtpCode?: number;
  safeMessage: string;
}

/**
 * Typed error raised by the Ethereal SMTP integration with retry classification.
 */
export class EtherealTransportError extends Error {
  readonly code: string;
  readonly permanent: boolean;
  readonly smtpCode?: number;

  constructor(
    message: string,
    options: { code: string; permanent: boolean; smtpCode?: number; cause?: unknown },
  ) {
    super(message);
    this.name = 'EtherealTransportError';
    this.code = options.code;
    this.permanent = options.permanent;
    this.smtpCode = options.smtpCode;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/**
 * Classifies Nodemailer/SMTP failures into permanent vs retryable errors without leaking secrets.
 */
export function classifySmtpError(err: unknown): ClassifiedSmtpError {
  if (err instanceof EtherealTransportError) {
    return {
      permanent: err.permanent,
      code: err.code,
      smtpCode: err.smtpCode,
      safeMessage: err.message,
    };
  }

  const record = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    responseCode?: unknown;
    message?: unknown;
  };

  const smtpCode = typeof record.responseCode === 'number' ? record.responseCode : undefined;
  const rawCode = typeof record.code === 'string' ? record.code : 'SMTP_ERROR';
  const rawMessage = typeof record.message === 'string' ? record.message : 'SMTP transport failed';
  // Strip any inline credential patterns if a transport library echoes connection URLs.
  const safeMessage = rawMessage.replace(/\/\/[^@\s]+@/g, '//[REDACTED]@').slice(0, 300);

  if (rawCode === 'EAUTH' || (smtpCode !== undefined && PERMANENT_SMTP_CODES.has(smtpCode))) {
    return { permanent: true, code: rawCode, smtpCode, safeMessage };
  }

  if (smtpCode !== undefined && smtpCode >= 500 && smtpCode < 600) {
    return { permanent: true, code: rawCode, smtpCode, safeMessage };
  }

  if (TRANSIENT_NETWORK_CODES.has(rawCode) || (smtpCode !== undefined && smtpCode >= 400 && smtpCode < 500)) {
    return { permanent: false, code: rawCode, smtpCode, safeMessage };
  }

  return { permanent: false, code: rawCode, smtpCode, safeMessage };
}
