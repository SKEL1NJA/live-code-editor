# Database Schema

PostgreSQL managed through Prisma ORM.

## Enums

### `RoomRole`

- `OWNER` — Full control over room settings, members, files, editing, and code execution.
- `EDITOR` — Can create, rename, edit, delete, and execute files in the room.
- `VIEWER` — Read-only access to room details and files; can view live edits and broadcast presence.

### `Language`

- `cpp` — C++ (compiled with `g++`)
- `python` — Python 3
- `java` — Java (compiled with `javac` and executed with `java`)
- `javascript` — JavaScript (Node.js)

## Tables

### `User`

| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `UUID` | Primary key |
| `email` | `TEXT` | Unique, stored lowercased |
| `displayName` | `TEXT` | Display name shown in rooms and presence |
| `passwordHash` | `TEXT` | Salted password hash (Scrypt / Argon2) |
| `createdAt` | `TIMESTAMPTZ` | Default `now()` |

### `Session`

| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `TEXT` | Primary key — SHA-256 hash of the cookie token (raw token is never stored) |
| `userId` | `UUID` | Foreign key to `User.id` (`ON DELETE CASCADE`) |
| `expiresAt` | `TIMESTAMPTZ` | Session expiry timestamp |
| `createdAt` | `TIMESTAMPTZ` | Default `now()` |

### `Room`

| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `UUID` | Primary key |
| `name` | `TEXT` | Room name |
| `ownerId` | `UUID` | Foreign key to `User.id` |
| `createdAt` | `TIMESTAMPTZ` | Default `now()` |
| `updatedAt` | `TIMESTAMPTZ` | Updated automatically |

### `RoomMember`

| Column | Type | Notes |
| :--- | :--- | :--- |
| `roomId` | `UUID` | Foreign key to `Room.id` (`ON DELETE CASCADE`) |
| `userId` | `UUID` | Foreign key to `User.id` (`ON DELETE CASCADE`) |
| `role` | `RoomRole` | `OWNER`, `EDITOR`, or `VIEWER` |
| `joinedAt` | `TIMESTAMPTZ` | Default `now()` |

Primary key is composite `(roomId, userId)` so each user has at most one role per room.

### `File`

| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `UUID` | Primary key |
| `roomId` | `UUID` | Foreign key to `Room.id` (`ON DELETE CASCADE`) |
| `name` | `TEXT` | File name (unique within a room) |
| `language` | `Language` | `cpp`, `python`, `java`, or `javascript` |
| `content` | `TEXT` | Plain-text snapshot for REST reads, execution, and code review |
| `yjsState` | `BYTEA?` | Encoded Yjs document state for lossless CRDT reload |
| `createdAt` | `TIMESTAMPTZ` | Default `now()` |
| `updatedAt` | `TIMESTAMPTZ` | Updated automatically |
