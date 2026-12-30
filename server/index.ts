import fs from 'node:fs';
import { loadConfig } from './config.js';
import { Db } from './db.js';
import { Scheduler } from './scheduler.js';
import { createAppServer } from './app.js';
import { redactSecrets } from './security.js';

function main(): void {
  const config = loadConfig();
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.mediaDir, { recursive: true });
  fs.mkdirSync(config.backupDir, { recursive: true });

  const db = new Db(config.dbPath);
  const scheduler = new Scheduler(db, config);
  const server = createAppServer(db, config, scheduler);

  server.listen(config.port, config.host, () => {
    console.log(
      `[${config.appName}] Listening on http://${config.host}:${config.port} (env=${config.nodeEnv}, db=${config.dbPath})`
    );
    scheduler.start();
  });

  const shutdown = (signal: string) => {
    console.log(`[${config.appName}] Received ${signal}; shutting down cleanly...`);
    scheduler.stop();
    server.close(() => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    console.error('[meridian-unhandled-rejection]', redactSecrets(String(reason)));
  });
}

main();
