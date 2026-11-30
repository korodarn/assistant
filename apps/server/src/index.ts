import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDatabase } from './db/client.ts';
import { seedDefaultRoles } from './db/seed.ts';

const config = loadConfig();
const { db } = createDatabase(config.databaseUrl);
seedDefaultRoles(db);

const app = createApp({ config, db });

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
  websocket: app.websocket,
});

console.log(`Server listening on http://${server.hostname}:${server.port}`);
