import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { mkdirSync } from "node:fs";

export type Row = Record<string, any>;
export interface Queryable { query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable {
  /** A small pool of its own for the match clock. */
  dedicated?: Db;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres server when a URL is given; otherwise embedded Postgres (PGlite), so the app runs with no setup. */
export async function openDb(url: string | null, dataDir: string): Promise<Db> {
  if (!url) {
    const db = await embedded(dataDir);
    await migrate(db);
    return db;
  }
  const setup = postgres(url, 60_000); // may wait for another instance to finish the same step
  try { await migrate(setup); } finally { await setup.close(); }
  const main = postgres(url, 5_000);
  const clock = postgres(url, 5_000, 3);
  return { ...main, dedicated: clock, close: async () => { await Promise.all([main.close(), clock.close()]); } };
}

/**
 * Every query has a time limit. Without one, a connection that goes silent (a failover, a dropped route) would
 * hold the simulator, and so the score, until the operating system gives up many minutes later.
 */
function postgres(url: string, timeoutMs: number, size = 15): Db {
  const pool = new pg.Pool({
    connectionString: url, max: size, connectionTimeoutMillis: 5_000, keepAlive: true,
    query_timeout: timeoutMs, // enforced here
    statement_timeout: timeoutMs, idle_in_transaction_session_timeout: timeoutMs, // and by the server, which then frees the row lock
  });
  pool.on("error", (e) => console.error("postgres connection lost:", e.message));
  return {
    query: async <T extends Row>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    async tx(fn) {
      const client = await pool.connect();
      let broken = false;
      // The pool only listens for errors on idle connections. Unheard, one lost between two queries ends the process.
      const lost = () => { broken = true; };
      client.on("error", lost);
      const run = async (sql: string, params: unknown[] = []) => {
        try { return (await client.query(sql, params)).rows; } catch (e) {
          if (!(e instanceof pg.DatabaseError)) broken = true; // no answer from the server: the connection is no use
          throw e;
        }
      };
      try {
        await run("BEGIN");
        const out = await fn({ query: async <T extends Row>(sql: string, params: unknown[] = []) => (await run(sql, params)) as T[] });
        await run("COMMIT");
        return out;
      } catch (e) {
        if (!broken) await run("ROLLBACK").catch(() => { broken = true; });
        throw e;
      } finally {
        client.release(broken);
        client.off("error", lost);
      }
    },
    close: () => pool.end(),
  };
}

async function embedded(dataDir: string): Promise<Db> {
  if (!dataDir.startsWith("memory://")) mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir);
  return {
    query: async <T extends Row>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    tx: (fn) => lite.transaction((t) => fn({
      query: async <T extends Row>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows,
    })) as Promise<any>,
    close: () => lite.close(),
  };
}

/** Each step runs once and is recorded. Never edit a released step: add the next number. */
const MIGRATIONS: [id: number, statements: string[]][] = [[1, [
  `CREATE TABLE IF NOT EXISTS users (
     id text PRIMARY KEY,
     email text NOT NULL UNIQUE,
     name text NOT NULL,
     password_hash text NOT NULL,
     role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS matches (
     id text PRIMARY KEY,
     title text NOT NULL,
     venue text NOT NULL,
     teams jsonb NOT NULL,
     state jsonb NOT NULL,
     loops boolean NOT NULL DEFAULT false,
     running boolean NOT NULL DEFAULT false,
     last_seq integer NOT NULL DEFAULT 0,
     game_start_seq integer NOT NULL DEFAULT 1,
     innings1 jsonb,
     last_score jsonb,
     next_ball_at timestamptz NOT NULL DEFAULT now(),
     sort integer NOT NULL DEFAULT 0
   )`,
  // The primary key makes a repeated sequence number impossible.
  `CREATE TABLE IF NOT EXISTS balls (
     match_id text NOT NULL REFERENCES matches(id),
     seq integer NOT NULL,
     game integer NOT NULL,
     innings smallint NOT NULL,
     over_no smallint NOT NULL,
     runs smallint NOT NULL,
     legal boolean NOT NULL,
     wicket boolean NOT NULL,
     data jsonb NOT NULL,
     commentary text,
     commentary_source text,
     created_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (match_id, seq)
   )`,
  `CREATE INDEX IF NOT EXISTS balls_by_over ON balls (match_id, game, innings, over_no)`,
  // The unique key is what stops a fan predicting the same over twice, even with parallel requests.
  `CREATE TABLE IF NOT EXISTS predictions (
     id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     match_id text NOT NULL REFERENCES matches(id),
     user_id text NOT NULL REFERENCES users(id),
     game integer NOT NULL,
     innings smallint NOT NULL,
     over_no smallint NOT NULL,
     bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
     status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
     points smallint NOT NULL DEFAULT 0,
     actual_runs smallint,
     created_at timestamptz NOT NULL DEFAULT now(),
     UNIQUE (match_id, user_id, game, innings, over_no)
   )`,
  `CREATE INDEX IF NOT EXISTS predictions_by_over ON predictions (match_id, game, innings, over_no)`,
  `CREATE TABLE IF NOT EXISTS chat (
     id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     match_id text NOT NULL REFERENCES matches(id),
     user_id text NOT NULL REFERENCES users(id),
     text text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS chat_by_match ON chat (match_id, id)`,
  // Blocked messages of the last minutes (as epoch milliseconds), and the mutes they led to.
  `CREATE TABLE IF NOT EXISTS chat_penalties (
     user_id text PRIMARY KEY REFERENCES users(id),
     strikes jsonb NOT NULL DEFAULT '[]',
     mutes integer NOT NULL DEFAULT 0,
     muted_until timestamptz
   )`,
  `CREATE TABLE IF NOT EXISTS summaries (
     match_id text NOT NULL REFERENCES matches(id),
     game integer NOT NULL,
     innings smallint NOT NULL,
     headline text NOT NULL,
     highlights jsonb NOT NULL,
     source text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (match_id, game, innings)
   )`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
     endpoint text PRIMARY KEY,
     user_id text NOT NULL REFERENCES users(id),
     match_id text NOT NULL REFERENCES matches(id),
     subscription jsonb NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL)`,
]], [2, [
  // Removes the chat typed on the live site while testing it: these ten messages only.
  `DELETE FROM chat WHERE match_id = 'demo' AND id <= 10
     AND created_at >= '2026-12-26T17:00:00Z' AND created_at < '2026-12-26T17:05:00Z'`,
]], [3, [
  // Removes one account's test predictions from the live leaderboards. The account itself stays.
  `DELETE FROM predictions WHERE user_id = '06aa3b23-60bf-47f9-8d45-6dd7eb222e78' AND created_at < '2026-12-27T15:00:00Z'`,
]]];

async function migrate(db: Db) {
  await db.tx(async (q) => {
    await q.query("SELECT pg_advisory_xact_lock(727274)"); // two instances may start together
    await q.query("CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await q.query("SELECT id FROM schema_migrations")).map((r) => r.id));
    for (const [id, statements] of MIGRATIONS) {
      if (done.has(id)) continue;
      for (const sql of statements) await q.query(sql);
      await q.query("INSERT INTO schema_migrations (id) VALUES ($1)", [id]);
    }
  });
}
