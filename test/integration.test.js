import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createApp } from '../src/app.js';

let server, io, url;
const clients = [];

before(async () => {
  ({ server, io } = createApp({ connectionLimit: 6 }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  for (const c of clients) c.disconnect();
  io.close();
});

const client = (opts = {}) => {
  const c = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
  clients.push(c);
  return c;
};
const once = (c, ev) => new Promise((r) => c.once(ev, r));
const ready = async (c) => { if (!c.connected) await once(c, 'connect'); return c; };
const ask = (c, ev, payload) => c.timeout(2000).emitWithAck(ev, payload);
const close = async (...cs) => { for (const c of cs) c.disconnect(); await new Promise((r) => setTimeout(r, 50)); };

test('nagłówki bezpieczeństwa i 404', async () => {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.doesNotMatch(res.headers.get('content-security-policy'), /upgrade-insecure-requests/, 'po HTTP nie wymuszamy HTTPS');
  assert.equal((await fetch(`${url}/nie-ma`)).status, 404);
  assert.equal((await fetch(`${url}/.env`)).status, 404);
});

test('obce Origin jest odrzucane (CSWSH)', async () => {
  const c = client({ extraHeaders: { origin: 'https://evil.example' } });
  const err = await once(c, 'connect_error');
  assert.ok(err);
});

test('losowy czat 1:1: dopasowanie, wiadomość, rozłączenie', async () => {
  const a = await ready(client());
  const b = await ready(client());
  assert.deepEqual(await ask(a, 'random:find'), { ok: true, waiting: true });
  const joinedA = once(a, 'room:joined');
  const joinedB = once(b, 'room:joined');
  assert.equal((await ask(b, 'random:find')).waiting, false);
  const [{ room }] = await Promise.all([joinedA, joinedB]);
  assert.equal(room.kind, 'random');
  assert.equal(room.code, undefined);

  const got = once(b, 'message');
  assert.equal((await ask(a, 'message', { text: '<b>cześć</b>' })).ok, true);
  const msg = await got;
  assert.equal(msg.text, '<b>cześć</b>');
  assert.equal(msg.nick, null, 'w 1:1 nie ujawniamy ksywki');

  const closed = once(b, 'room:closed');
  await ask(a, 'room:leave');
  assert.equal((await closed).reason, 'left');
  assert.equal((await ask(b, 'message', { text: 'halo?' })).error, 'no-room');
  await close(a, b);
});

test('pokój prywatny: tworzenie, dołączanie przez kod, limit', async () => {
  const owner = await ready(client());
  const guest = await ready(client());
  const third = await ready(client());
  await ask(guest, 'profile:nick', { nick: 'Ania' });

  assert.equal((await ask(owner, 'room:create', { name: 'x', limit: 2 })).error, 'invalid-room-name');
  assert.equal((await ask(owner, 'room:create', { name: 'Ekipa', limit: 99 })).error, 'invalid-room-size');
  const { ok, code } = await ask(owner, 'room:create', { name: 'Ekipa', limit: 2 });
  assert.ok(ok);

  const presence = once(owner, 'room:presence');
  const joined = once(guest, 'room:joined');
  assert.equal((await ask(guest, 'room:join-code', { code: code.toUpperCase() })).ok, true);
  assert.equal((await joined).room.name, 'Ekipa');
  assert.deepEqual(await presence, { event: 'join', nick: 'Ania', count: 2 });

  assert.equal((await ask(third, 'room:join-code', { code })).error, 'room-full');

  const got = once(owner, 'message');
  await ask(guest, 'message', { text: 'hej' });
  assert.equal((await got).nick, 'Ania');
  await close(owner, guest, third);
});

test('rate limit wiadomości', async () => {
  const a = await ready(client());
  const b = await ready(client());
  await ask(a, 'room:join-topic', { topic: 'gry' });
  await ask(b, 'room:join-topic', { topic: 'gry' });
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => ask(a, 'message', { text: `m${i}` })));
  assert.ok(results.some((r) => r.error === 'rate-limited'));
  assert.ok(results.filter((r) => r.ok).length <= 8);
  await close(a, b);
});

test('złośliwe payloady nie wywracają serwera', async () => {
  const a = await ready(client());
  for (const p of [null, 1, 'x', [], { text: { a: 1 } }, { topic: '__proto__' }, { code: 'constructor' }]) {
    a.emit('message', p);
    a.emit('room:join-topic', p);
    a.emit('room:join-code', p);
    a.emit('room:create', p);
    a.emit('profile:nick', p);
  }
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  await close(a);
});

test('limit połączeń na IP', async () => {
  const many = Array.from({ length: 7 }, () => client());
  const results = await Promise.all(
    many.map((c) => Promise.race([once(c, 'connect').then(() => 'ok'), once(c, 'connect_error').then((e) => e.message)])),
  );
  assert.equal(results.filter((r) => r === 'ok').length, 6);
  assert.ok(results.includes('too-many-connections'));
  await close(...many);
});

test('wideo 1:1: sygnalizacja dopiero po zgodzie, tylko do partnera', async () => {
  const a = await ready(client());
  const b = await ready(client());
  const joined = Promise.all([once(a, 'room:joined'), once(b, 'room:joined')]);
  await ask(a, 'random:find');
  await ask(b, 'random:find');
  await joined;

  // przed zgodą sygnały nie są przekazywane
  let leaked = false;
  b.on('video:signal', () => (leaked = true));
  a.emit('video:signal', { type: 'offer', sdp: 'v=0' });
  assert.equal((await ask(b, 'video:accept')).error, 'no-request', 'nie można zaakceptować bez prośby');

  const request = once(b, 'video:request');
  assert.deepEqual(await ask(a, 'video:request'), { ok: true, accepted: false });
  await request;
  assert.equal(leaked, false);

  const accepted = once(a, 'video:accept');
  assert.equal((await ask(b, 'video:accept')).ok, true);
  await accepted;

  const signal = once(b, 'video:signal');
  a.emit('video:signal', { type: 'offer', sdp: 'v=0\r\n', evil: '<script>' });
  assert.deepEqual(await signal, { type: 'offer', sdp: 'v=0\r\n' }, 'nadmiarowe pola są odrzucane');

  const candidate = once(a, 'video:signal');
  b.emit('video:signal', { type: 'candidate', candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
  assert.equal((await candidate).candidate.sdpMid, '0');

  const ended = once(b, 'video:end');
  await ask(a, 'video:end');
  await ended;
  leaked = false;
  a.emit('video:signal', { type: 'offer', sdp: 'v=0' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(leaked, false, 'po zakończeniu wideo sygnały znów są blokowane');
  await close(a, b);
});

test('wideo: jednoczesna prośba obu stron = zgoda; niedostępne w pokojach grupowych', async () => {
  const a = await ready(client());
  const b = await ready(client());
  const joined = Promise.all([once(a, 'room:joined'), once(b, 'room:joined')]);
  await ask(a, 'random:find');
  await ask(b, 'random:find');
  await joined;
  const accepted = once(a, 'video:accept');
  await ask(a, 'video:request');
  assert.deepEqual(await ask(b, 'video:request'), { ok: true, accepted: true });
  await accepted;
  await close(a, b);

  const c = await ready(client());
  await ask(c, 'room:join-topic', { topic: 'ogolny' });
  assert.equal((await ask(c, 'video:request')).error, 'no-room');
  await close(c);
});
