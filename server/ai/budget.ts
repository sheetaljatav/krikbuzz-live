import type { Db } from "../db.ts";
import type { Budget } from "./llm.ts";

/** Google resets its daily quotas at midnight Pacific time, so a day here is counted the same way. */
export const quotaDay = (at = new Date()) => at.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

/** A daily number of calls, counted in the database so that restarts and other instances share it. */
export function dailyBudget(db: Db, key: string, limit: number, day: () => string = quotaDay): Budget {
  let spentOn = "";
  return {
    spent: () => limit === 0 || spentOn === day(),
    async take() {
      const today = day();
      if (limit === 0 || spentOn === today) return false;
      // One statement, so two instances cannot both take the last call. No row comes back once the limit is reached.
      const rows = await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, jsonb_build_object('day', $2::text, 'calls', 1))
         ON CONFLICT (key) DO UPDATE SET value = CASE WHEN settings.value->>'day' = $2::text
           THEN jsonb_build_object('day', $2::text, 'calls', (settings.value->>'calls')::int + 1) ELSE EXCLUDED.value END
         WHERE settings.value->>'day' <> $2::text OR (settings.value->>'calls')::int < $3::int
         RETURNING key`, [key, today, limit]);
      if (rows.length) return true;
      if (spentOn === today) return false; // another call has already said so
      spentOn = today;
      console.warn(`${key}: the daily limit of ${limit} is used up, plain lines until midnight Pacific time`);
      return false;
    },
  };
}
