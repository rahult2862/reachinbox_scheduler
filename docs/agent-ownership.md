# ReachInbox Assignment — Agent Ownership and Parallel Workflow

## Shared-workspace rules

All agents must open this exact project folder: C:\Users\tirup\reachinbox-scheduler. Keep one Latch daemon running. Do not create separate clones or worktrees for the four agents unless the team later changes the workflow.

Latch hooks coordinate writes; they do not launch agents, resolve merge conflicts, or replace review. If a write is blocked, wait for the lock to clear and reread the file. Do not bypass a hook or force an edit. A lock on a different file is expected parallel activity, not a conflict.

## Ownership map

### Codex — architecture and integration owner

Phase 1, before parallel implementation:
- Own docs/architecture.md, docs/api-contract.md, and docs/agent-ownership.md.
- Review and approve the architecture and contract with the user.

Implementation ownership after Phase 1:
- backend/src/app.ts and backend/src/server.ts
- backend/src/routes/** and central API validation/middleware
- backend/src/db/** and all database schema/migrations
- infra/** and root package configuration
- README and final integration

Codex owns shared files. Other agents must request changes to these paths rather than editing them.

### Claude Code — BullMQ scheduler and rate limits

Own:
- backend/src/queue/**
- backend/src/workers/**
- backend/src/rate-limit/**
- tests/backend/queue/** and tests/backend/rate-limit/**

Deliver:
- outbox dispatcher, stable BullMQ delayed jobs, worker startup/shutdown
- configurable worker concurrency and retry/backoff
- atomic Redis per-sender/hour reservations, spacing, and defer-to-next-window behavior
- status transitions and integration notes for Codex

Do not edit database migrations, route registration, shared configuration, or integrations.

### Cursor — frontend

Own:
- frontend/**

Deliver:
- Google login screen and authenticated dashboard
- CSV/text parse preview and compose form
- scheduled/sent tables with search, loading, empty, and error states
- Slack connected/disconnected settings UI
- API client and frontend types matching api-contract.md

Do not edit backend or root configuration. If the API contract needs a change, send the proposal to Codex first.

### Antigravity — external integrations

Own:
- backend/src/auth/google/**
- backend/src/integrations/ethereal/**
- backend/src/integrations/slack/**
- backend/src/integrations/elasticsearch/**
- backend/src/queue-dashboard/**

Deliver:
- real Google OAuth callback and session adapter/module
- Ethereal transport and sender connection check
- Slack OAuth connect/disconnect and deduplicated rate-limit notifier
- Elasticsearch idempotent upsert/search module
- authenticated Bull Board adapter

Do not edit central route registration, database schema/migrations, shared types, or root package configuration. Send required wiring/dependency changes to Codex.

## Staged execution

1. Codex reviews the contracts. No agent starts implementation until paths, API types, statuses, and ownership are agreed.
2. Codex creates only the scaffold and shared database schema/config; announce the exact files before implementation begins.
3. Claude, Cursor, and Antigravity implement in their owned paths in parallel. Each reads this file and the API contract first.
4. Agents report completed files, environment variables, and integration points. Do not claim a feature works until it is integrated and verified.
5. Codex wires route registration, app startup, migrations, Docker Compose, README, and final review. If a shared file must change, Codex owns the change.
6. Verify the full flow, restart persistence, idempotent duplicate schedule request, multiple senders, concurrency, hourly cap deferral, Slack notification, and search. Prepare the five-minute demo only after the end-to-end flow works.

## Prompts for each implementation agent

### Claude Code

Read docs/assignment.md, docs/architecture.md, docs/api-contract.md, and docs/agent-ownership.md. Implement only your assigned BullMQ queue, outbox dispatcher, worker, and Redis rate-limit modules. No cron jobs. Use stable email IDs for BullMQ job IDs and replay-safe Redis reservations. Respect campaign and sender limits and defer rather than drop when capped. Do not edit shared schema, routes, or root configuration. Report changed files and exact wiring needed from Codex.

### Cursor

Read docs/assignment.md, docs/architecture.md, docs/api-contract.md, and docs/agent-ownership.md. Implement only frontend/** using Next.js/React, TypeScript, and Tailwind. Match the supplied Figma if available; the assignment copy currently has a blank Figma URL, so use a polished accessible layout and note the assumption. Implement Google session handling, CSV/text recipient preview, compose, scheduled/sent tables, search, Slack connection state, loading/empty/error states. Do not edit backend or shared contracts. Report API assumptions.

### Antigravity

Read docs/assignment.md, docs/architecture.md, docs/api-contract.md, and docs/agent-ownership.md. Implement only the assigned Google OAuth, Ethereal SMTP, Slack OAuth/notifier, Elasticsearch, and Bull Board modules in your owned directories. Use encrypted secret storage through the agreed adapter, scope integrations to authenticated users, and deduplicate one Slack message per sender/hour. Do not edit routes, migrations, shared types, or root package files. Report required dependencies, environment variables, and integration points to Codex.

### Codex integration

After the others finish, integrate their modules into the central routes and server, own DB/migrations/infra, and compare the working system against every requirement in docs/assignment.md. Keep the README honest about implemented behavior, especially SMTP crash ambiguity and search indexing lag.
