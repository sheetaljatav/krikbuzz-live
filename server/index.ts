import { existsSync } from "node:fs";
if (existsSync(".env")) process.loadEnvFile(".env");

const { AI_FEATURES, loadConfig, providersFor } = await import("./config.ts");
const { openDb } = await import("./db.ts");
const { createApp } = await import("./app.ts");

const config = loadConfig();
const db = await openDb(config.databaseUrl, config.dataDir);
const app = await createApp(config, db);
await new Promise<void>((resolve, reject) => {
  app.server.once("error", reject);
  app.server.listen(config.port, resolve);
});
await app.simulator.start();
console.log(`Krikbuzz Live on http://localhost:${config.port}`);
console.log(`database: ${config.databaseUrl ? "Postgres" : `embedded (${config.dataDir})`}; redis: ${config.redisUrl ? "on" : "off"}; AI: ${config.llm.map((p) => `${p.name} (${p.model})`).join(", ") || "off, using commentary written in advance"}`);
if (config.llm.length) console.log(`AI use: ${AI_FEATURES.map((f) => `${f} ${providersFor(config, f).map((p) => p.name).join(" > ")}`).join("; ")}; commentary stops at ${config.commentaryDailyCalls} calls a day`);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    await app.close();
    await db.close();
    process.exit(0);
  });
}
