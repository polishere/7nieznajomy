import { createApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';

const { server, io } = createApp();

server.listen(port, host, () => {
  console.log(`🚀 Gościna działa na http://localhost:${port}`);
});

const shutdown = (signal) => {
  console.log(`\n${signal} – zamykam serwer…`);
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
