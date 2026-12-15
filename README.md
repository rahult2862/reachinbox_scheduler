# ReachInbox Email Scheduler

A Next.js dashboard and Express API for scheduling Ethereal emails. PostgreSQL stores campaigns and messages, an outbox feeds persistent BullMQ delayed jobs, Redis allocates sender/hour capacity and spacing, and Elasticsearch powers search. No cron jobs are used.

## Requirements

- Node.js 20 or newer and npm
- Docker Desktop with Compose
- A Google OAuth client for sign-in
- An Ethereal account for SMTP sending
- Slack OAuth credentials only if you want live rate-limit notifications

## Local setup (PowerShell)

From the repository root:

```powershell
Copy-Item .env.example .env
```

Generate two secrets and put them in `.env`:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Use one generated value for `SESSION_SECRET` and a second for `ENCRYPTION_KEY`. `ENCRYPTION_KEY` must be 64 hexadecimal characters. Fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

In Google Cloud Console, create a Web OAuth client and add this authorized redirect URI:

```text
http://localhost:4000/api/v1/auth/google/callback
```

Start the data services, install dependencies, then start the API and dashboard:

```powershell
npm run infra:up
npm run setup
npm run dev
```

The API applies the SQL migration when it starts. Open [http://localhost:3000](http://localhost:3000). The health endpoint is [http://localhost:4000/api/v1/health](http://localhost:4000/api/v1/health).

To stop the app, press Ctrl+C. Stop local services with:

```powershell
npm run infra:down
```

The named Docker volumes preserve PostgreSQL, Redis, and Elasticsearch data. `infra:down` keeps the volumes. To erase local development data, use `docker compose -f infra/docker-compose.yml down -v`.

## Configure email and Slack

1. Sign in with Google.
2. In Settings, create an Ethereal test account at [ethereal.email](https://ethereal.email) if you do not already have one.
3. Add its SMTP username and password in Settings, then use **Test connection**.
4. Slack is optional. Create a Slack app, enable OAuth v2 with `chat:write` and `incoming-webhook` scopes, and set its redirect URL to `http://localhost:4000/api/v1/integrations/slack/callback`. Add `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` to `.env`, restart, then connect from Settings.

If Slack credentials are blank, the API remains usable and the dashboard shows Slack as disconnected. Google OAuth credentials are required for login; there is no mock login route.

## Environment settings

See [.env.example](.env.example). Important controls:

- `EMAIL_WORKER_CONCURRENCY`: simultaneous worker jobs (default 5).
- `EMAIL_JOB_ATTEMPTS`: BullMQ retry count (default 5).
- `MIN_SENDER_SPACING_MS`: minimum gap between starts for one sender (default 2000 ms).
- `DEFAULT_SENDER_HOURLY_LIMIT`: hard sender cap (default 100); campaign requests can set a lower cap.
- `MAX_CAMPAIGN_RECIPIENTS`: request size guard (default 5000).
- `ENCRYPTION_KEY`: AES-256-GCM key for stored SMTP and Slack credentials. Keep it stable; changing it makes existing credentials unreadable.

## How scheduling works

The schedule API creates the campaign, per-recipient messages, idempotency record, and schedule outbox rows in one PostgreSQL transaction. A continuously running dispatcher claims those rows with `FOR UPDATE SKIP LOCKED`, reserves replay-safe sender/hour slots in Redis, and adds stable `email-<id>` BullMQ delayed jobs. The worker claims each message in PostgreSQL before sending. PostgreSQL outbox rows, Redis AOF, BullMQ job IDs, and Docker volumes preserve future work across restarts.

The Redis Lua reservation enforces fixed UTC-hour campaign and sender counters plus sender spacing. If a cap is full, it assigns the next available UTC hour rather than dropping the message. Slack notification events are unique per sender and UTC hour; a disconnected integration is skipped. Elasticsearch indexing is an outbox side effect, so search may lag briefly while PostgreSQL remains authoritative.

Ethereal SMTP does not provide a portable idempotency key. If SMTP accepted a message but the process failed before PostgreSQL recorded `sent`, the worker marks the delivery ambiguous and suppresses an automatic retry to avoid sending a likely duplicate. Review that message manually in the dashboard.

## Useful commands

```powershell
npm run typecheck
npm run build
npm run db:migrate
npm run infra:logs
```

The migrations are in `backend/src/db/migrations`. For a production deployment, set the same environment values in the host, use durable managed PostgreSQL and Redis, and expose the API and frontend behind HTTPS. Do not use the local Docker credentials or disable Elasticsearch security in production.
