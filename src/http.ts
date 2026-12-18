// REST API (Hono). Only the SvelteKit server calls it; browsers never do.
// Response bodies use the shared types from @peterho0101/arcade-core.
import { Hono, type Context } from "hono";
import type { ApiError, AuthResponse, GameList, GameView, User } from "@peterho0101/arcade-core";
import { bearerToken, checkPassword, createSession, deleteSession, hashPassword, toUser, userForSession, type UserRow } from "./auth.ts";
import type { Db } from "./db.ts";
import { GameStore, seatOf } from "./games.ts";
import { checkLogin, checkShot, checkSignup, GAME_ID, readJson } from "./validate.ts";

type Env = { Variables: { user: User | null; token: string | null } };
type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 500;

export function createApp(db: Db): Hono<Env> {
  const app = new Hono<Env>();
  const games = new GameStore(db);
  const fail = (c: Context, status: ErrorStatus, error: string) => c.json<ApiError>({ error }, status);

  app.get("/health", (c) => c.json({ ok: true }, 200));

  // Who is calling? Every /api request may carry "Authorization: Bearer <session token>".
  app.use("/api/*", async (c, next) => {
    const token = bearerToken(c.req.header("Authorization"));
    c.set("token", token);
    c.set("user", token ? await userForSession(db, token) : null);
    await next();
  });

  // ---------- accounts ----------

  app.post("/api/auth/signup", async (c) => {
    const input = checkSignup(await readJson(c));
    if (!input.ok) return fail(c, 400, input.error);
    const { email, password, name } = input.value;

    const exists = await db.query(`SELECT 1 FROM users WHERE lower(email) = $1`, [email]);
    if (exists.length > 0) return fail(c, 409, "An account with that email already exists");

    let row: UserRow | undefined;
    try {
      [row] = await db.query<UserRow>(`INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id, email, name`, [
        email,
        name,
        await hashPassword(password),
      ]);
    } catch (err) {
      // Two signups racing for the same email: the unique index decides
      if ((err as { code?: string }).code === "23505") return fail(c, 409, "An account with that email already exists");
      throw err;
    }
    if (!row) return fail(c, 500, "Could not create the account");
    return c.json<AuthResponse>({ token: await createSession(db, row.id), user: toUser(row) }, 201);
  });

  app.post("/api/auth/login", async (c) => {
    const input = checkLogin(await readJson(c));
    if (!input.ok) return fail(c, 400, input.error);
    const [row] = await db.query<UserRow & { password_hash: string }>(`SELECT id, email, name, password_hash FROM users WHERE lower(email) = $1`, [
      input.value.email,
    ]);
    if (!row || !(await checkPassword(input.value.password, row.password_hash))) return fail(c, 401, "Wrong email or password");
    return c.json<AuthResponse>({ token: await createSession(db, row.id), user: toUser(row) }, 200);
  });

  app.post("/api/auth/logout", async (c) => {
    const token = c.get("token");
    if (!token || !c.get("user")) return fail(c, 401, "Not logged in");
    await deleteSession(db, token); // the token stops working immediately
    return c.json({ ok: true }, 200);
  });

  app.get("/api/auth/me", (c) => {
    const user = c.get("user");
    return user ? c.json<User>(user, 200) : fail(c, 401, "Not logged in");
  });

  // ---------- games ----------

  app.get("/api/games", async (c) => {
    const user = c.get("user");
    if (!user) return fail(c, 401, "Log in to see games");
    return c.json<GameList>(await games.list(Number(user.id)), 200);
  });

  app.post("/api/games", async (c) => {
    const user = c.get("user");
    if (!user) return fail(c, 401, "Log in to create a game");
    const id = await games.create(Number(user.id));
    const row = await games.find(id);
    if (!row) return fail(c, 500, "Could not create the game");
    return c.json<GameView>(await games.view(row, Number(user.id)), 201);
  });

  app.get("/api/games/:id", async (c) => {
    const id = c.req.param("id");
    if (!GAME_ID.test(id)) return fail(c, 400, "Invalid game id");
    const row = await games.find(id);
    if (!row) return fail(c, 404, "Game not found");
    const user = c.get("user");

    if (row.status !== "finished") {
      // Logged-out visitors may only see finished games
      if (!user) return fail(c, 401, "Log in to view a game in progress");
      // A game in progress is private to its two players
      if (row.status === "active" && seatOf(row, Number(user.id)) === null) return fail(c, 403, "This game is between two other players");
    }
    return c.json<GameView>(await games.view(row, user ? Number(user.id) : null), 200);
  });

  app.post("/api/games/:id/players", async (c) => {
    const user = c.get("user");
    if (!user) return fail(c, 401, "Log in to join a game");
    const id = c.req.param("id");
    if (!GAME_ID.test(id)) return fail(c, 400, "Invalid game id");

    return games.withLock(id, async () => {
      const row = await games.find(id);
      if (!row) return fail(c, 404, "Game not found");
      if (row.player1 === Number(user.id)) return fail(c, 409, "You created this game; wait for someone to join");
      if (row.status !== "waiting") return fail(c, 409, "This game already has two players");
      await games.join(row, Number(user.id));
      const updated = (await games.find(id))!;
      return c.json<GameView>(await games.view(updated, Number(user.id)), 201);
    });
  });

  app.post("/api/games/:id/shots", async (c) => {
    const user = c.get("user");
    if (!user) return fail(c, 401, "Log in to play");
    const id = c.req.param("id");
    if (!GAME_ID.test(id)) return fail(c, 400, "Invalid game id");
    const shot = checkShot(await readJson(c));
    if (!shot.ok) return fail(c, 400, shot.error);

    return games.withLock(id, async () => {
      const row = await games.find(id);
      if (!row) return fail(c, 404, "Game not found");
      if (seatOf(row, Number(user.id)) === null) return fail(c, 403, "You are not a player in this game");
      if (row.status === "waiting") return fail(c, 409, "Wait for a second player to join");
      if (row.status === "finished") return fail(c, 409, "This game is over");

      const problem = await games.shoot(row, Number(user.id), shot.value.x, shot.value.y);
      if (problem === "not-your-turn") return fail(c, 409, "It's not your turn");
      if (problem === "repeat") return fail(c, 409, "You already fired at that square");

      const updated = (await games.find(id))!;
      return c.json<GameView>(await games.view(updated, Number(user.id)), 201);
    });
  });

  app.notFound((c) => fail(c, 404, "Not found"));

  // Anything unexpected becomes a clean JSON 500 instead of a stack trace
  app.onError((err, c) => {
    console.error(err);
    return fail(c, 500, "Server error");
  });

  return app;
}
