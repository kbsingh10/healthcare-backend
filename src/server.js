'use strict';

const { openDatabase, DB_PATH } = require('./db');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
// Bind to loopback only: the API must be reachable only through Nginx.
const HOST = process.env.HOST || '127.0.0.1';

const db = openDatabase();
const app = createApp(db);

const server = app.listen(PORT, HOST, () => {
  console.log(`healthcare-backend listening on http://${HOST}:${PORT} (db: ${DB_PATH})`);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
