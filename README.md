# Live Code Editor

A collaborative web-based code editor with shared rooms, role-based access, live cursors, persistent files, container-based code execution, and optional Gemini-backed code review.

**Live demo:** https://collab-editor-uday.duckdns.org  
*(This is a demo deployment and may be offline at times.)*

## Features

- **Accounts and sessions:** Register, log in, and log out with opaque random session tokens. The server stores only the SHA-256 hash in PostgreSQL and sends the raw token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` when `NODE_ENV=production`).
- **Rooms and roles:** Create rooms, invite users by email, and assign `OWNER`, `EDITOR`, or `VIEWER` roles. Every room, file, WebSocket, execution, and review operation checks membership and role on the server.
- **Real-time editing and presence:** Multiple users can edit the same file concurrently with Yjs over WebSockets, with live cursors and viewer/editor awareness.
- **File persistence:** Create, rename, edit, and delete `cpp`, `python`, `java`, and `javascript` files. Both plain-text snapshots (`content`) and encoded Yjs state (`yjsState`) are stored in PostgreSQL.
- **Code execution:** Run `cpp`, `python`, `java`, and `javascript` files with optional `stdin` inside ephemeral Docker containers with strict resource, network, and time limits.
- **AI code review:** Sends the active file from the backend to the Gemini API using `GEMINI_API_KEY` and returns Zod-validated, line-referenced review comments.

## Tech Stack

| Area | Stack |
| :--- | :--- |
| Frontend | React 19, TypeScript, Vite 7, Tailwind CSS 4, CodeMirror 6, React Router 7 |
| Real-time sync | Yjs, `y-protocols`, `y-codemirror.next`, `lib0`, `@fastify/websocket` |
| Backend | Node.js 22, Fastify 5, TypeScript, Zod |
| Database | PostgreSQL 16, Prisma ORM 6 |
| Code runner | Docker (`debian:bookworm-slim` with `g++`, `python3`, `openjdk-17-jdk-headless`, `nodejs`) |
| AI review | Gemini API (`gemini-flash-lite-latest` by default) |
| Testing and CI | Vitest, Testing Library, jsdom, GitHub Actions |

## Architecture

```mermaid
flowchart LR
    Browser["Browser (React + CodeMirror + Yjs)"]
    Caddy["Caddy (HTTPS, static files, reverse proxy)"]
    API["Fastify API and WebSocket Server (127.0.0.1:3000)"]
    DB["PostgreSQL 16 (127.0.0.1:5433)"]
    Sandbox["Docker Sandbox Containers (no network)"]
    Gemini["Gemini API"]

    Browser -->|HTTPS /api/*| Caddy
    Browser -->|WSS /ws/*| Caddy
    Browser -->|HTTPS static assets| Caddy
    Caddy -->|/api/* and /ws/*| API
    API -->|Prisma| DB
    API -->|docker run --rm| Sandbox
    API -->|HTTPS backend call| Gemini
```

### Repository Layout

- [`apps/web`](apps/web) — React + Vite + Tailwind + CodeMirror client
- [`apps/api`](apps/api) — Fastify REST and WebSocket backend, Prisma schema, tests, and review evaluation scripts
- [`packages/shared`](packages/shared) — Shared Zod schemas and TypeScript types
- [`docker/docker-compose.yml`](docker/docker-compose.yml) — Local PostgreSQL 16 container bound to `127.0.0.1`
- [`docker/sandbox`](docker/sandbox) — Minimal non-root sandbox Dockerfile and `runner.py`
- [`.github/workflows/ci.yml`](.github/workflows/ci.yml) — GitHub Actions workflow for typecheck, tests, sandbox build, and workspace builds
- [`docs`](docs) — Detailed architecture, API contract, database schema, and review evaluation docs

## How It Works

### Live Sync (Yjs + WebSockets)

- Clients connect to `/ws/rooms/:roomId/files/:fileId` using the `session` cookie.
- During the HTTP upgrade, the server validates the `Origin` header, session cookie, room membership, and that `:fileId` belongs to `:roomId`.
- Binary frames follow `y-protocols`:
  - `MessageType 0 (Sync)` carries state vectors, diffs, and incremental updates. `VIEWER` connections receive updates, but incoming `Sync` update frames from a `VIEWER` are dropped server-side.
  - `MessageType 1 (Awareness)` carries ephemeral presence data (cursor, selection, display name, role).
- Removing a member closes their active WebSocket connections for that room with code `4403`. Downgrading an `EDITOR` to `VIEWER` updates the server-side role immediately so further edit frames are ignored.
- Session revocation or expiry closes open WebSocket connections.

### Code Execution (Docker Sandbox)

- Only `OWNER` and `EDITOR` roles can call `POST /api/rooms/:roomId/files/:fileId/execute`. Requests are rate-limited per user and capped by concurrency limits (`DEFAULT_MAX_CONCURRENT_CONTAINERS = 4`, queue size `2x` max concurrent).
- Each run spawns a disposable container via [`apps/api/src/modules/execution/docker.runner.ts`](apps/api/src/modules/execution/docker.runner.ts) using the image built from [`docker/sandbox/Dockerfile`](docker/sandbox/Dockerfile):
  - `--rm`, `--network=none`, `--cpus=0.5`
  - `--memory=128m` (`256m` for Java) with matching `--memory-swap`
  - `--pids-limit=32` (`64` for Java)
  - `--read-only` root filesystem with `--tmpfs /tmp:rw,exec,nosuid,nodev,size=64m`
  - `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user 10001:10001`
- Code length header, source code, and optional `stdin` are piped over `stdin` to `/usr/local/bin/runner.py`.
- Output is capped at 64 KiB per stream by default. Timeouts default to `EXECUTION_TIMEOUT_MS` (minimum `8000` ms for `java` and `cpp`). Timed-out or oversized runs force-kill the container and retry cleanup on failure.

### AI Code Review

- Only `OWNER` and `EDITOR` roles can call `POST /api/rooms/:roomId/files/:fileId/review`. Requests are rate-limited per user and subject to concurrency limits, caching, and output token caps.
- The backend calls the Gemini API directly using `GEMINI_API_KEY`; the key is never sent to the browser.
- File content is passed as untrusted data with numbered lines, random per-request nonce delimiters, and a separate system instruction ([`apps/api/src/modules/review/gemini.reviewer.ts`](apps/api/src/modules/review/gemini.reviewer.ts)).
- Responses are validated with Zod, and comments referencing out-of-range line numbers are dropped.
- Returns `503` if `GEMINI_API_KEY` is unset, `413` if the file exceeds 100,000 characters, `429` when rate-limited, `504` on timeout, and `502` on malformed output.

## Local Setup (Windows PowerShell)

### Prerequisites

- Node.js 22+ and npm
- Docker Desktop (running)
- Optional: a Gemini API key for code review

### Steps from a Fresh Clone

```powershell
git clone https://github.com/SKEL1NJA/live-code-editor.git
cd live-code-editor

npm ci
Copy-Item .env.example .env
```

Edit `.env` and replace `CHANGE_ME_GENERATE_STRONG_PASSWORD` in `POSTGRES_PASSWORD`, `DATABASE_URL`, and `TEST_DATABASE_URL` with your own password. Optionally set `GEMINI_API_KEY`.

```powershell
npm run db:up
npm run db:generate --workspace=@live-code-editor/api
npm run db:migrate
npm run sandbox:build
npm run build --workspace=@live-code-editor/shared
```

Start the API and web client in two separate PowerShell terminals:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Open `http://localhost:5173`. The Vite dev server proxies `/api` and `/ws` to `http://localhost:3000` (overridable with `VITE_DEV_API_TARGET`).

## Environment Variables

Template: [`.env.example`](.env.example). Startup validation lives in [`apps/api/src/config/env.ts`](apps/api/src/config/env.ts).

| Variable | Example / Default | Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `3000` | API and WebSocket port |
| `HOST` | `0.0.0.0` | Interface the Fastify server binds |
| `POSTGRES_USER` | `lce_app` | PostgreSQL user for Docker Compose |
| `POSTGRES_PASSWORD` | `CHANGE_ME_GENERATE_STRONG_PASSWORD` | Required by Docker Compose |
| `POSTGRES_DB` | `live_code_editor` | PostgreSQL database name |
| `POSTGRES_PORT` | `5433` | Host port mapped to `127.0.0.1:5433` |
| `DATABASE_URL` | `postgresql://lce_app:CHANGE_ME_GENERATE_STRONG_PASSWORD@127.0.0.1:5433/live_code_editor?schema=public` | Rejects empty or weak placeholder passwords when `NODE_ENV=production` |
| `TEST_DATABASE_URL` | `postgresql://lce_app:CHANGE_ME_GENERATE_STRONG_PASSWORD@127.0.0.1:5433/live_code_editor_test?schema=public` | Must point to an isolated database ending in `_test` |
| `SESSION_TTL_DAYS` | `7` | Session lifetime in days (`1`–`90`) |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origin |
| `SANDBOX_IMAGE` | `live-code-editor-sandbox:latest` | Docker image tag for code execution |
| `EXECUTION_TIMEOUT_MS` | `5000` | Execution timeout in ms (`500`–`30000`) |
| `GEMINI_API_KEY` | *(empty)* | Optional; review returns `503` when empty |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Gemini model name |
| `REVIEW_TIMEOUT_MS` | `45000` | Review timeout in ms (`1000`–`120000`) |

## Tests and Checks

With PostgreSQL running, the sandbox image built, and `TEST_DATABASE_URL` configured:

```powershell
npm run db:generate --workspace=@live-code-editor/api
npm run db:deploy:test --workspace=@live-code-editor/api
npm run build --workspace=@live-code-editor/shared
npm run typecheck
npm test
npm run build
```

This matches the sequence run by GitHub Actions in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

### Code Review Evaluation Set

A small benchmark lives in [`apps/api/eval/review-dataset.ts`](apps/api/eval/review-dataset.ts) with runner [`apps/api/eval/run-eval.ts`](apps/api/eval/run-eval.ts). It contains **6 cases** (6 expected bugs total, including 1 prompt-injection case and 1 clean helper function to check false alarms). Because the test set is small, treat the recorded results in [`docs/review-eval.md`](docs/review-eval.md) as a basic sanity check rather than a broad accuracy measure.

To run it with `GEMINI_API_KEY` set in `.env`:

```powershell
npm run eval:review --workspace=@live-code-editor/api
```

## Deployment

The demo at https://collab-editor-uday.duckdns.org runs on a single AWS EC2 `t3.micro` instance (Ubuntu 24.04 LTS, 25 GiB `gp3` volume, 2 GB swap file) in `ap-south-1` (Mumbai):

- **Domain and HTTPS:** DuckDNS (`collab-editor-uday.duckdns.org`) with Caddy obtaining and renewing HTTPS certificates automatically.
- **Reverse proxy and static files:** Caddy serves the built React app from `/var/www/live-code-editor` (copied from `apps/web/dist`) with SPA fallback and proxies `/api/*` and `/ws/*` to `http://127.0.0.1:3000`.
- **API service:** Runs under `systemd` (`live-code-editor-api`) with `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=3000`, `CORS_ORIGIN=https://collab-editor-uday.duckdns.org`, and `.env` stored only on the server with `chmod 600`.
- **Database and sandbox:** PostgreSQL 16 runs via [`docker/docker-compose.yml`](docker/docker-compose.yml) bound to `127.0.0.1:5433`. The sandbox Docker image is built locally on the instance.
- **Firewall (security group):** Ports `80` and `443` are open for web traffic and certificate renewal; SSH port `22` is restricted to the administrator's IPv4 address. Ports `3000` and `5433` are not exposed publicly.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — Request layering, Yjs design, folder structure, security principles, and known limitations
- [`docs/api-contract.md`](docs/api-contract.md) — REST endpoints, request/response shapes, and WebSocket contract
- [`docs/database-schema.md`](docs/database-schema.md) — Tables, columns, and enums
- [`docs/review-eval.md`](docs/review-eval.md) — Code review evaluation cases and recorded results

## Known Limitations

Documented in [`docs/architecture.md#known-limitations`](docs/architecture.md#known-limitations):

- Client-controlled awareness IDs in [`apps/api/src/modules/collab/collab.manager.ts`](apps/api/src/modules/collab/collab.manager.ts) could allow interference with another user's cursor or presence entry.
- Downgrading an `EDITOR` to `VIEWER` takes effect on the server immediately, but an open editor tab does not switch to read-only until refreshed.
- Gemini request timeout clearing happens before the response body is read, and response size is not explicitly bounded in [`apps/api/src/modules/review/gemini.reviewer.ts`](apps/api/src/modules/review/gemini.reviewer.ts).
- Code review sends the active file contents to the Gemini API without secret scanning, an in-UI external-data disclosure, or a room-level toggle to disable it.
- User-controlled filenames are placed outside the untrusted code delimiters in the review prompt.
- Expired entries in `SlidingWindowRateLimiter` are only pruned when the same key is checked again.
- File deletion is immediate with no soft delete, version history, or recovery.
- Collaboration state, rate limiters, concurrency limits, and WebSocket revocation are held in process memory (single API instance only).
- Room creation, file creation, and per-account storage have no quotas.
- Room invitations match accounts by email without email verification.
