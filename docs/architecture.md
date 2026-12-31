# Architecture

## Overview

The collaborative code editor backend is organized around four components:

1. **REST API (Fastify + TypeScript):** Handles authentication, room management, member roles, file management, and code execution requests.
2. **Real-Time Sync Server (WebSockets + Yjs):** Maintains open connections for users editing the same file so edits and presence updates propagate immediately.
3. **Database (PostgreSQL + Prisma):** Stores users, server-side sessions, rooms, room memberships with roles, and saved files.
4. **Sandboxed Code Execution (Docker):** Runs user code (C++, Python, Java, JavaScript) inside disposable, locked-down containers with no network access and strict resource and time limits.

## Request Layering

Every HTTP request follows a clear separation of responsibilities:

```text
Route (HTTP / WS)
  -> Input Validation (Zod)
  -> Authentication & Room Permission Guard
  -> Service (Business Logic)
  -> Repository / Prisma (Database)
```

- **Routes** translate HTTP or WebSocket input into typed service calls and map errors to status codes.
- **Validation (Zod)** rejects malformed payloads and invalid IDs before any business logic runs.
- **Guards** verify the session cookie and the caller's role inside the target room on every request.
- **Services** enforce rules (ownership, permissions, Yjs state merging, sandbox limits).
- **Database layer (Prisma)** handles parameterized queries and transactions.

## Why Yjs?

When two people edit the same file at the same time:

- Sending full file text causes the slower request to overwrite the faster one.
- Sending character indexes causes edits to land in the wrong spot when another user inserts or deletes text earlier in the file.

Yjs solves both issues using a **CRDT (Conflict-free Replicated Data Type)**:

- Every character gets a unique, immutable ID linked to its neighbors instead of relying on a shifting numeric index.
- Regardless of network arrival order, every client and the server converge to the exact same document state.
- **Awareness** handles temporary, non-persisted state such as live cursors, text selections, and which members are currently viewing the file.
- Because the server participates in the Yjs sync, it enforces permissions on the wire: `VIEWER` connections receive document updates and can broadcast presence ("is viewing"), but incoming document update frames from a `VIEWER` are dropped.

## Folder Structure

```text
live-code-editor/
├── .github/
│   └── workflows/
│       └── ci.yml                 # Automated typecheck, tests, and builds on main pushes/PRs
├── docs/                          # Architecture, schema, API contract, milestones
├── docker/
│   ├── docker-compose.yml         # Local PostgreSQL for development and tests
│   └── sandbox/
│       └── Dockerfile             # Minimal locked-down image for C++, Python, Java, JS
├── packages/
│   └── shared/                    # Shared Zod schemas and TypeScript types
├── apps/
│   ├── api/                       # Fastify backend
│   │   ├── prisma/
│   │   │   └── schema.prisma      # Database tables and migrations
│   │   ├── src/
│   │   │   ├── config/            # Validated environment variables (Zod)
│   │   │   ├── plugins/           # Auth, Prisma, WebSocket setup
│   │   │   ├── modules/
│   │   │   │   ├── auth/          # Register, login, logout, session guard
│   │   │   │   ├── rooms/         # Room CRUD, member roles, permission checks
│   │   │   │   ├── files/         # File CRUD and persistence service
│   │   │   │   ├── collab/        # Yjs WebSocket handler and permission enforcement
│   │   │   │   ├── execution/     # Docker sandbox runner (C++, Python, Java, JS)
│   │   │   │   └── review/        # Gemini API code review endpoint and validation
│   │   │   ├── app.ts             # Fastify app builder (reused by tests)
│   │   │   └── server.ts          # Entry point that binds the port
│   │   └── test/                  # Vitest integration and security tests
│   └── web/                       # React + Vite + Tailwind + CodeMirror frontend
├── .env.example                   # Safe template (real .env is never committed)
├── .gitignore
└── package.json                   # npm workspaces root
```

## Security Principles

- **Server-side sessions:** Opaque random session tokens stored hashed in PostgreSQL and sent in `HttpOnly`, `SameSite=Lax` cookies (`Secure` in production). Logout revokes access immediately.
- **Authorization on every action:** Every room, file, WebSocket, and execution operation checks `RoomMember` role membership server-side.
- **Zero trust for user code:** User submissions run inside ephemeral containers with `--network=none`, `--cpus=0.5`, strict memory and swap caps, `--pids-limit`, `--read-only` root filesystem with limited writable `/tmp`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, unprivileged user, output byte limits, and hard timeouts.
- **Secrets management:** All secrets and database URLs come from environment variables validated at startup with Zod.
