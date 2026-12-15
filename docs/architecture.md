# ReachInbox Email Scheduler — Architecture

## Goal and scope

Build the assignment as a small, production-shaped email scheduling product. A signed-in user adds one or more Ethereal sender accounts, uploads recipients, schedules a campaign, and views its queued and completed email messages.

The assignment is not asking for lead discovery, AI copy generation, real-provider sending, or a general-purpose CRM.

## Chosen stack

- Monorepo with a TypeScript Express API and a Next.js/React TypeScript + Tailwind frontend.
- PostgreSQL is the relational source of truth. Use Prisma for ordinary queries/migrations; use parameterized SQL inside transactions for any atomic claim operation that needs row locking.
- Redis backs BullMQ and the atomic sender scheduling/rate-limit allocator.
- Elasticsearch indexes email documents for dashboard search. PostgreSQL remains authoritative.
- Ethereal SMTP is the only mail transport in this assignment.
- Bull Board exposes queue state behind authenticated access.
- Docker Compose runs the API, web, PostgreSQL, Redis, and Elasticsearch for local development.

## High-level components

1. Web app handles Google sign-in, sender setup, CSV parsing, schedule form, email tables, search, and Slack connection status.
2. Express API authenticates requests, validates inputs, owns campaign/email records, and exposes the dashboard APIs.
3. PostgreSQL stores users, senders, campaigns, individual recipient emails, integrations, and transactional outbox records.
4. Outbox dispatcher is a long-running process, not a cron job. It claims pending outbox rows and adds stable, delayed BullMQ jobs.
5. Redis atomically allocates sender send slots, enforcing the configured per-sender hourly cap and minimum spacing across workers/instances.
6. BullMQ worker sends due messages through Ethereal, updates PostgreSQL, and emits outbox events for indexing and notifications.
7. Elasticsearch receives idempotent document upserts from the outbox dispatcher. Search is eventually consistent.
8. Slack notifier sends one notification per sender/hour window when a sender first hits its cap. Missing or disconnected Slack integration is a no-op.

## Data model

All timestamps are stored in UTC. Every user-owned record is scoped by userId.

- User: id, Google subject, name, email, avatar URL, createdAt.
- EmailSender: id, userId, fromName, fromEmail, Ethereal SMTP host/port/username and encrypted password, active flag.
- Campaign: id, userId, senderId, subject, body, startAt, delayBetweenEmailsMs, hourlyLimit, status, createdAt.
- EmailMessage: id, campaignId, userId, senderId, normalized recipient, subject/body snapshot, requestedAt, scheduledAt, sentAt, status, attemptCount, lastError, providerMessageId, idempotencyKey.
- SlackIntegration: id, userId, workspace/team ID, encrypted bot token, connectedAt, revokedAt.
- OutboxEvent: id, eventType, aggregateId, payload, createdAt, processedAt, attempts, lastError. Unique event key prevents duplicate dispatch.
- SenderRateReservation: held in Redis by sender/hour and email ID; reservation-by-email makes replay idempotent.

Suggested email states: scheduled, sending, sent, failed, cancelled. A message in scheduled or sending is not shown as sent. Failed is terminal for the dashboard unless an explicit retry action is later added.

## Scheduling and restart behavior

1. The schedule API validates the user, active sender, recipient addresses, start time, delay, and hourly cap. It requires an Idempotency-Key for the request (or derives a stable request fingerprint) and rejects a repeated key with the original result.
2. In one PostgreSQL transaction, create the campaign, one EmailMessage per normalized recipient, and one outbox row per message. Give every message a unique idempotency key.
3. The dispatcher claims unprocessed outbox rows with a database-safe claim (for example, SKIP LOCKED), in requested order per sender. It reserves a sender slot using one atomic Redis operation, then adds a BullMQ delayed job with stable jobId email-<emailId>. A retry after a crash reuses the same reservation and BullMQ job ID.
4. The Redis allocator chooses a send time no earlier than the campaign's requested slot and the sender's next available slot. It enforces the stricter of the campaign hourlyLimit and configured sender maximum; it also enforces the larger of campaign spacing and configured minimum spacing. When a sender's hourly bucket is full, the next reservation moves into the next available hour window. This preserves per-sender order as much as possible.
5. The worker claims the EmailMessage with a conditional database transition from scheduled to sending, sends through Ethereal, and records sent or failed. BullMQ retry/backoff handles transient failures. A permanent validation/configuration failure becomes failed.
6. On process restart, PostgreSQL outbox rows not yet acknowledged are retried, Redis reservations and BullMQ jobs persist, and workers resume waiting/delayed jobs. Configure Redis append-only persistence in Docker Compose and keep PostgreSQL on a named volume. Do not flush Redis on deploy.
7. Stable request keys, message unique keys, conditional DB state transitions, Redis reservation keys, and BullMQ job IDs make repeated API requests and dispatcher retries idempotent.

No cron is used. The dispatcher is a continuously running process that polls/claims pending outbox rows with a short wait when none are available; BullMQ delayed jobs perform the time-based scheduling.

## Rate-limit behavior

- The cap entered in the compose form is per campaign; the environment-configured maximum is a hard ceiling per sender. The effective limit is the smaller value.
- Redis is the shared authority, not process memory. A Lua script or equivalent atomic Redis transaction must claim the sender/hour capacity, enforce spacing, and make reservation replay-safe.
- A full bucket moves the email to the next available hour rather than failing or dropping it.
- On the first capacity deferral for a sender/hour, write a uniquely keyed notification outbox event. The Slack notifier sends it if that user has a connected integration. De-duplicate notification events so 1,000 deferred emails do not cause 1,000 Slack messages.
- Document whether hour windows are fixed UTC hours or rolling 60-minute windows. Use fixed UTC hour windows for this assignment and make that visible in the UI/help text.

## Delivery semantics and duplicate boundary

Use idempotency at the API, database, outbox, Redis reservation, and BullMQ layers. There is one unavoidable SMTP ambiguity: a process can stop after Ethereal accepted a message but before PostgreSQL records sent. SMTP does not provide a portable idempotency key, so strict exactly-once external delivery cannot be promised. The worker should minimize this window, include a stable Message-ID header where supported, avoid blind retry when the DB already records sent, and document the crash trade-off. The restart demo should prove that future waiting jobs survive restart and are not replayed from the beginning.

## Search and queue dashboard

- Upsert each email into Elasticsearch with PostgreSQL email ID as the document ID. Index recipient, subject, body, sender, status, campaign ID, and timestamps.
- Indexing is driven by outbox events and may lag briefly. Search can filter in Elasticsearch, then use PostgreSQL for authoritative status/details.
- Bull Board shows queue and job state, is protected by the same authenticated session or an admin guard, and is not publicly accessible without authentication.

## Authentication and secrets

- Google OAuth is real; after callback, create/load the User and establish an HTTP-only, SameSite session cookie. In production use Secure cookies and a strong session secret.
- Scope every sender, campaign, email, and Slack connection by authenticated user. Do not accept userId from the browser as authority.
- Store Slack OAuth tokens and sender SMTP passwords encrypted at rest using a key supplied through environment configuration. Never commit real secrets or print them to logs.
- OAuth redirect URLs, session secrets, encryption key, database URL, Redis URL, Elasticsearch URL, worker concurrency, default sender hourly cap, and minimum sender spacing are environment configuration.

## Proposed repository layout

- backend/src/app.ts and server.ts — Express setup and process startup
- backend/src/routes/ — route composition and request validation
- backend/src/auth/ — Google OAuth and session handling
- backend/src/db/ — Prisma schema, migrations, repositories, transactions
- backend/src/campaigns/ — scheduling API and campaign logic
- backend/src/queue/ — BullMQ queue setup and outbox dispatcher
- backend/src/workers/ — email worker and status transitions
- backend/src/rate-limit/ — Redis atomic slot allocator and rate policies
- backend/src/integrations/ethereal/ — Ethereal transport
- backend/src/integrations/slack/ — Slack OAuth and notifier
- backend/src/integrations/elasticsearch/ — indexing and search
- backend/src/queue-dashboard/ — authenticated Bull Board mounting
- frontend/ — Next.js app, UI components, API client
- infra/docker-compose.yml — local services
- docs/ — assignment, architecture, API contract, agent ownership

The exact folder names may be adjusted by the integrator before implementation, but ownership boundaries in agent-ownership.md must remain clear.

## Non-goals and assumptions

- One user owns their senders and Slack integration; no organization/team administration is required.
- CSV is parsed and validated in the browser; only normalized email addresses are sent to the API.
- Campaign body and subject are the same for each recipient in the first version; personalization is not required.
- Cancellation, editing queued campaigns, attachments, unsubscribe management, and real SMTP providers are out of scope unless time remains.
- The Figma URL in the supplied assignment is blank. Build a polished dashboard and record this as an assumption.
