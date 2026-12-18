# hoangho-arcade-api (Project 3)

The **Hono** backend for Battleship in Hoang Ho's arcade. It owns accounts, sessions and every
game: ship positions, whose turn it is, hits and misses, and the winner. Rules come from
[`@peterho0101/arcade-core`](../arcade-core), the same package the frontend uses.

Only the SvelteKit server ([`hoangho-arcade`](../hoangho-arcade)) calls this API; browsers never do.

## Run locally

```bash
npm install
cp .env.example .env
npm start          # http://localhost:4000
npm test           # 9 integration tests against a real server
npm run typecheck  # tsc --noEmit
```

With `DATABASE_URL` empty, the API uses **PGlite** (Postgres compiled to WebAssembly, stored in
`./.data`), so no database install is needed. On Render, set `DATABASE_URL` to a Postgres database.

| Variable | Meaning |
|---|---|
| `PORT` | Port to listen on (Render sets it) |
| `DATABASE_URL` | Postgres connection string; empty = PGlite |
| `DATABASE_SSL` | `true` when the URL is an external one that needs TLS |

## Auth

- Signup with **email + password**; the email is unique at the database level (`UNIQUE INDEX ON lower(email)`).
- Passwords are hashed with **bcrypt** (12 rounds) before they reach the database (`src/auth.ts`).
- Login returns a random **session token**. The SvelteKit server stores it in an httpOnly cookie and
  sends it back as `Authorization: Bearer <token>`. Only the token's SHA-256 is stored.
- Logout deletes the session row, so the token stops working immediately.
- User objects in responses are `{ id, email, name }`: never the password hash.

## Endpoints

All bodies are JSON. Errors are always `{ "error": string }`.

| Method & path | Auth | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/auth/signup` | – | `{ email, password, name? }` | `201 { token, user }` | `400` invalid, `409` email taken |
| `POST /api/auth/login` | – | `{ email, password }` | `200 { token, user }` | `400` missing fields, `401` wrong credentials |
| `POST /api/auth/logout` | ✓ | – | `200 { ok: true }` | `401` |
| `GET /api/auth/me` | ✓ | – | `200 user` | `401` |
| `GET /api/games` | ✓ | – | `200 { waiting, mine }` | `401` |
| `POST /api/games` | ✓ | – | `201 GameView` (both fleets placed randomly) | `401` |
| `GET /api/games/:id` | see below | – | `200 GameView` | `400` bad id, `401`, `403`, `404` |
| `POST /api/games/:id/players` | ✓ | – | `201 GameView` (joined as player 2) | `401`, `404`, `409` own game / already full |
| `POST /api/games/:id/shots` | ✓ | `{ x, y }` (0–9) | `201 GameView` | `400` invalid coords, `401`, `403` not a player, `404`, `409` not your turn / repeat / not active |
| `GET /health` | – | – | `200 { ok: true }` | – |

**Who may see `GET /api/games/:id`:** a waiting game: any logged-in user (so they can join); an
active game: only its two players (`403` for others, `401` when logged out); a finished game:
everyone, including logged-out visitors.

### GameView (from `@peterho0101/arcade-core`)

```ts
{
  id, status: 'waiting' | 'active' | 'finished', players: [{ id, name }],
  turn: userId | null, winner: userId | null, createdAt,
  you: userId | null,
  myBoard:    { ships, shots } | null,   // the viewer's own board, in full
  enemyBoard: { shots, sunk } | null,    // the opponent's board: shots and SUNK ships only
  revealed:   { players, boards } | null, // finished games only
  lastShot:   { x, y, hit, by } | null
}
```

## Server-authoritative state and data hygiene

- Fleets are placed with `createRandomBoard()` when a game is created; turns, hits/misses and the
  winner are decided here with `isValidShot`, `updateBoard` and `isGameComplete`.
- Each player's board is stored in its **own row** (`battleship_boards`), and responses are built by
  `GameStore.view()`: the opponent's board goes through `opponentView()`, which keeps only shots and
  sunk ships. You can confirm in the browser's Network tab that afloat enemy ships never appear.
- Changes to one game are queued (`withLock`) so two shots arriving together are applied one at a
  time; the second gets `409 It's not your turn`.
- Every response sets its status explicitly (`c.json(data, 200)`), `app.onError` turns unexpected
  errors into `500 { error }`, and `app.notFound` returns a JSON `404`.

## Deploy (Render)

`render.yaml` creates the web service and a free Postgres database. The API installs [`@peterho0101/arcade-core`](https://www.npmjs.com/package/@peterho0101/arcade-core) 2.x from the npm registry.

## Credits

This README was AI-written, which the assignment allows.
