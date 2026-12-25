import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { mkdirSync } from "node:fs";

export type Row = Record<string, any>;
export interface Queryable { query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres server when a URL is given; otherwise embedded Postgres (PGlite), so the app runs with no setup. */
export async function openDb(url: string | null, dataDir: string): Promise<Db> {
  const db = url ? postgres(url) : await embedded(dataDir);
  await migrate(db);
  return db;
}

function postgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 15, connectionTimeoutMillis: 10_000 });
  pool.on("error", (e) => console.error("postgres connection lost:", e.message));
  return {
    query: async <T extends Row>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    async tx(fn) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query("BEGIN");
        const out = await fn({ query: async <T extends Row>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[] });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => { broken = true; });
        throw e;
      } finally {
        client.release(broken);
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

const MIGRATIONS = [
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
];

async function migrate(db: Db) {
  await db.tx(async (q) => {
    await q.query("SELECT pg_advisory_xact_lock(727274)"); // two instances may start together
    for (const sql of MIGRATIONS) await q.query(sql);
  });
}
