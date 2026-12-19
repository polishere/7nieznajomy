import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { attachChat } from './chat.js';
import { config, isOriginAllowed, securityHeaders } from './security.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

export function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(securityHeaders);

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.use(
    express.static(publicDir, {
      dotfiles: 'deny',
      index: 'index.html',
      maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
    }),
  );
  app.use((_req, res) => res.status(404).sendFile('404.html', { root: publicDir }));
  // bez śladów stosu w odpowiedziach
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(err.status || 500).type('text/plain').send('Wystąpił błąd serwera.');
  });

  const server = createServer(app);
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;

  const io = new Server(server, {
    serveClient: true,
    maxHttpBufferSize: 64 * 1024, // opis SDP połączenia wideo bywa kilkunastokilobajtowy
    pingTimeout: 20_000,
    pingInterval: 25_000,
    cors: { origin: false },
    allowRequest: (req, cb) => cb(null, isOriginAllowed(req)),
  });
  const chat = attachChat(io, options);

  return { app, server, io, chat };
}
