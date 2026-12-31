# REST & WebSocket Contract

All REST bodies and route parameters are validated with Zod. Validation failures return `400 Bad Request` with structured issue details.

## Authentication

- Mechanism: server-side session token stored in an `HttpOnly`, `SameSite=Lax` cookie (`session`).
- In production (`NODE_ENV=production`), the cookie also sets `Secure`.
- The raw token is sent only in the cookie; PostgreSQL stores its SHA-256 hash.

### Auth Endpoints

| Method | Path | Body | Success | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | `{ email, password, displayName }` | `201` + sets cookie | `409` if email already registered |
| `POST` | `/api/auth/login` | `{ email, password }` | `200` + sets cookie | `401` on invalid credentials |
| `POST` | `/api/auth/logout` | — | `204` + clears cookie | Deletes session row from database |
| `GET` | `/api/auth/me` | — | `200` | Returns current user; `401` if unauthenticated |

## Rooms & Permissions

All endpoints require a valid session (`401` otherwise).

| Method | Path | Role | Body | Success | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/rooms` | Any user | `{ name }` | `201` | Creator is added as `OWNER` in the same transaction |
| `GET` | `/api/rooms` | Any user | — | `200` | Lists rooms where the user is a member |
| `GET` | `/api/rooms/:roomId` | Member | — | `200` | Room details, members, and file metadata; `403` for non-members |
| `POST` | `/api/rooms/:roomId/members` | `OWNER` | `{ email, role }` | `201` | `role` is `EDITOR` or `VIEWER` |
| `PATCH` | `/api/rooms/:roomId/members/:userId` | `OWNER` | `{ role }` | `200` | Cannot demote the room owner; triggers live WS permission sync |
| `DELETE` | `/api/rooms/:roomId/members/:userId` | `OWNER` or self | — | `204` | Owner cannot remove self; immediately closes target's WS connections |

## Files

All endpoints require a valid session and membership in `:roomId`.

| Method | Path | Role | Body | Success | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/rooms/:roomId/files` | `OWNER` / `EDITOR` | `{ name, language, content? }` | `201` | `language`: `cpp`, `python`, `java`, `javascript` |
| `GET` | `/api/rooms/:roomId/files/:fileId` | Member | — | `200` | Returns file metadata and plain-text `content` |
| `PATCH` | `/api/rooms/:roomId/files/:fileId` | `OWNER` / `EDITOR` | `{ name }` | `200` | Rename file |
| `DELETE` | `/api/rooms/:roomId/files/:fileId` | `OWNER` / `EDITOR` | — | `204` | Deletes file and closes active WS connections for it |

## Code Execution

| Method | Path | Role | Body | Success |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/rooms/:roomId/files/:fileId/execute` | `OWNER` / `EDITOR` | `{ stdin?: string }` | `200` |

Response shape:

```json
{
  "stdout": "Hello, world!\n",
  "stderr": "",
  "exitCode": 0,
  "timedOut": false,
  "durationMs": 142
}
```

Supported languages: `cpp`, `python`, `java`, `javascript`.
`VIEWER` and non-member requests return `403`. Rate-limited per user.

## Code Review

| Method | Path | Role | Body | Success |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/rooms/:roomId/files/:fileId/review` | `OWNER` / `EDITOR` | — | `200` |

Calls the Gemini API strictly from the backend using `GEMINI_API_KEY`. Code is sent as untrusted data with numbered lines, random per-request nonce delimiters, and a separate system instruction. Responses are validated with Zod, and comments citing out-of-range line numbers are dropped.

Response shape:

```json
{
  "summary": "Found one potential bug.",
  "comments": [
    {
      "line": 3,
      "severity": "error",
      "category": "bug",
      "message": "Loop condition uses <= instead of <, causing an out-of-bounds read.",
      "suggestion": "Change i <= values.length to i < values.length."
    }
  ],
  "model": "gemini-flash-lite-latest",
  "durationMs": 642
}
```

`VIEWER` and non-member requests return `403`. Rate-limited per user (`429`). Returns `503` if `GEMINI_API_KEY` is not configured, `504` on timeout, `502` on malformed or invalid model output, and `413` if the file exceeds 100,000 characters.

## WebSocket Sync Contract

- **URL:** `ws://localhost:3000/ws/rooms/:roomId/files/:fileId`
- **Handshake Checks (HTTP upgrade):**
  1. Valid `session` cookie required — otherwise rejected with `401` (or closed with `4401`).
  2. Caller must be a member of `:roomId` and `:fileId` must belong to `:roomId` — otherwise rejected with `403` (or closed with `4403`).
- **Binary Framing (`y-protocols`):**
  - `MessageType 0 (Sync)`: Step 1 (state vector), Step 2 (diff), and incremental updates.
    - **Server permission rule:** `VIEWER` connections receive `Sync` Step 2 and broadcast updates, but any `Sync` update (`SyncStep2` / `Update`) sent *by* a `VIEWER` is ignored.
  - `MessageType 1 (Awareness)`: Presence metadata (display name, role, color, cursor/selection). Allowed for `OWNER`, `EDITOR`, and `VIEWER` so rooms show who is currently viewing. The server tags/validates presence updates against the authenticated user rather than trusting arbitrary impersonated fields.
- **Live Permission Revocation:**
  - When a member is removed from a room, their active WebSocket connections for that room are closed immediately with code `4403`.
  - When an `EDITOR` is downgraded to `VIEWER`, their connection's role is updated immediately so subsequent edit frames are dropped.
