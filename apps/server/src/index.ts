import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDatabase } from './db/client.ts';
import { seedDefaultRoles } from './db/seed.ts';

const config = loadConfig();
const { db, sqlite, close } = createDatabase(config.databaseUrl);
seedDefaultRoles(db);

const app = createApp({ config, db, sqlite });

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
  websocket: app.websocket,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, shutting down server...`);
  try {
    await app.llmManager.dispose();
  } catch (err) {
    console.error('[shutdown] Failed to stop managed LLM process:', err);
  }
  server.stop(true);
  close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

console.log(`Server listening on http://${server.hostname}:${server.port}`);
