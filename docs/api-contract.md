# ReachInbox Email Scheduler — API Contract

## General conventions

- API prefix: /api/v1.
- JSON request and response bodies use camelCase.
- All timestamps are ISO-8601 UTC strings.
- Authenticated routes use the Google OAuth session cookie. The API derives user identity from the server session, never a userId supplied by the client.
- Errors use { error: { code, message, details? } }. Validation errors return 400; unauthenticated returns 401; forbidden resource access returns 403 or 404; unexpected errors return 500.
- List endpoints are paginated with page (default 1) and pageSize (default 25, maximum 100), and return { items, page, pageSize, total }.

## Auth

- GET /api/v1/auth/google starts Google OAuth and redirects to Google.
- GET /api/v1/auth/google/callback validates the OAuth response, creates/loads the user, establishes the session, then redirects to the frontend dashboard.
- GET /api/v1/auth/me returns { user: { id, name, email, avatarUrl } } or 401.
- POST /api/v1/auth/logout clears the session and returns 204.

## Senders

- GET /api/v1/senders returns the authenticated user's senders.
- POST /api/v1/senders creates an Ethereal sender. Request: { fromName, fromEmail, smtpHost, smtpPort, smtpUsername, smtpPassword }. The password is encrypted at rest and never returned. Response includes sender id, display fields, active, and createdAt.
- POST /api/v1/senders/:senderId/test verifies the Ethereal transport and returns { ok, previewUrl? }.
- Sender records are always scoped to the logged-in user.

## Schedule a campaign

POST /api/v1/campaigns

Headers:
- Idempotency-Key: stable client-generated key for one submit action.

Request:
- senderId: string
- subject: non-empty string
- body: non-empty string
- recipients: string[] of addresses parsed from the uploaded file
- startAt: ISO UTC timestamp
- delayBetweenEmailsMs: non-negative integer
- hourlyLimit: positive integer requested for this campaign

Validation:
- Reject malformed addresses, empty recipient lists, duplicate normalized recipients within the request, invalid timestamps, inactive/foreign senders, and limits outside configured bounds.
- Effective hourly limit is min(request hourlyLimit, configured per-sender maximum).
- The backend stores the request atomically in PostgreSQL before acknowledging it.

Response 202:
- { campaignId, status: "scheduled", recipientCount, requestedStartAt, estimatedLastScheduledAt, emailIds }

A repeat of the same Idempotency-Key returns the original campaign response and does not create or enqueue duplicate email rows. Do not expose SMTP credentials in any response.

## Email lists and search

GET /api/v1/emails?status=scheduled|sending|sent|failed&query=<text>&senderId=<id>&campaignId=<id>&page=<n>&pageSize=<n>

Response item:
- id, campaignId, recipient, subject, senderId, senderEmail
- status: scheduled | sending | sent | failed | cancelled
- requestedAt, scheduledAt, sentAt, attemptCount, lastError

Search query searches recipient, subject, and body through Elasticsearch. PostgreSQL is the source of truth for displayed status. If Elasticsearch is unavailable, return a clear 503 for search requests; non-search list filters may query PostgreSQL directly.

GET /api/v1/emails/:emailId returns one authenticated user's email message. Return 404 for another user's ID.

## Slack integration

- GET /api/v1/integrations/slack/status returns { connected, workspaceName? }.
- GET /api/v1/integrations/slack/connect starts the real Slack OAuth authorize flow.
- GET /api/v1/integrations/slack/callback validates state, exchanges the code, encrypts and stores the token, then redirects back to settings.
- DELETE /api/v1/integrations/slack disconnects/revokes the stored integration and returns 204.
- Rate-limit notification delivery is server-to-server and is not triggered by a browser endpoint. No connected integration means skip notification without failing email scheduling.

## Queue dashboard and health

- GET /admin/queues serves authenticated Bull Board.
- GET /api/v1/health returns { status: "ok", dependencies: { postgres, redis, elasticsearch } }. Liveness may be ok while an optional search dependency is degraded; readiness should report dependency status separately.

## Internal application events

These are implementation contracts, not public HTTP routes:
- email.schedule.requested — durable outbox event that causes a delayed BullMQ job to be created.
- email.sent — updates the PostgreSQL state and schedules an Elasticsearch upsert.
- email.failed — updates status, captures a safe error summary, and schedules an Elasticsearch upsert.
- sender.rate_limit_hit — uniquely keyed by senderId and UTC hour window; Slack notification is at most once per key.

## Frontend expectations

- On startup, call auth/me. Redirect unauthenticated users to login.
- Parse CSV/text locally, show detected and rejected counts, and send only validated addresses.
- The Schedule button sends one POST /campaigns request with an Idempotency-Key; disable it while pending and preserve the key when retrying the same submission.
- Scheduled and Sent tabs call the email list endpoint with status filters. Show explicit loading, empty, and error states.
- The top-level UI shows the session user's name, email, avatar, and logout action.
