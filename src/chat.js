import { randomInt } from 'node:crypto';
import { RoomManager, TOPIC_ROOMS } from './rooms.js';
import {
  parseIceServers,
  randomGuestNick,
  sanitizeSignal,
  sanitizeCode,
  sanitizeMessage,
  sanitizeNick,
  sanitizeRoomName,
  sanitizeRoomSize,
} from './validation.js';
import { clientIp, config, createConnectionLimiter, createRateLimiter } from './security.js';

const VIOLATIONS_BEFORE_KICK = 20;

/** Publiczny widok pokoju – nigdy nie wysyłamy id innych gniazd. */
function roomView(room, userId) {
  const topic = room.kind === 'topic' ? TOPIC_ROOMS.find((t) => `topic:${t.id}` === room.id) : null;
  return {
    kind: room.kind,
    name: room.name,
    topic: topic?.id,
    emoji: topic?.emoji,
    code: room.kind === 'private' ? room.code : undefined,
    limit: room.limit,
    count: room.members.size,
    isOwner: room.owner === userId,
  };
}

export function attachChat(io, { connectionLimit = config.maxConnectionsPerIp } = {}) {
  const rooms = new RoomManager();
  const connections = createConnectionLimiter(connectionLimit);
  /** @type {Map<string, {nick: string}>} */
  const users = new Map();
  const iceServers = parseIceServers(process.env.ICE_SERVERS);

  // --- throttlowane rozgłoszenia --------------------------------------------
  const throttle = (fn, ms) => {
    let timer = null;
    return () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; fn(); }, ms);
    };
  };
  const broadcastOnline = throttle(() => io.emit('online', io.engine.clientsCount), 300);
  const broadcastTopics = throttle(() => io.to('lobby').emit('rooms:topics', rooms.topicSummary()), 500);

  const nickOf = (id) => users.get(id)?.nick ?? 'Gość';

  const leaveCurrent = (socket, reason) => {
    const result = rooms.leave(socket.id);
    if (!result) return;
    const { room, remaining, closed } = result;
    socket.leave(room.id);

    if (closed) {
      for (const other of remaining) {
        const otherSocket = io.sockets.sockets.get(other);
        otherSocket?.leave(room.id);
        otherSocket?.join('lobby');
        io.to(other).emit('room:closed', { reason });
      }
    } else if (remaining.length) {
      io.to(room.id).emit('room:presence', {
        event: 'leave',
        nick: nickOf(socket.id),
        count: room.members.size,
      });
    }
    if (room.kind === 'topic') broadcastTopics();
  };

  const enterRoom = (socket, room) => {
    socket.leave('lobby');
    socket.join(room.id);
    socket.emit('room:joined', { room: roomView(room, socket.id), nick: nickOf(socket.id) });
    if (room.kind !== 'random') {
      socket.to(room.id).emit('room:presence', {
        event: 'join',
        nick: nickOf(socket.id),
        count: room.members.size,
      });
    }
    if (room.kind === 'topic') broadcastTopics();
  };

  // --- warstwa połączeń --------------------------------------------------------
  io.use((socket, next) => {
    const ip = clientIp(socket.request);
    if (!connections.acquire(ip)) return next(new Error('too-many-connections'));
    socket.data.ip = ip;
    next();
  });

  io.on('connection', (socket) => {
    users.set(socket.id, { nick: randomGuestNick(randomInt) });
    socket.join('lobby');

    const generalLimit = createRateLimiter({ burst: 30, refillMs: 100 });
    const messageLimit = createRateLimiter({ burst: 8, refillMs: 1000 });
    const roomLimit = createRateLimiter({ burst: 6, refillMs: 2000 });
    const videoLimit = createRateLimiter({ burst: 6, refillMs: 1500 });
    // kandydaci ICE przychodzą seriami – osobny, hojniejszy budżet
    const signalLimit = createRateLimiter({ burst: 80, refillMs: 100 });
    let violations = 0;

    const violation = () => {
      if (++violations >= VIOLATIONS_BEFORE_KICK) socket.disconnect(true);
    };

    // każde zdarzenie: ogólny limit + ack zawsze jako funkcja
    socket.use(([event, ...args], next) => {
      if (event !== 'video:signal' && !generalLimit()) {
        violation();
        const ack = args.at(-1);
        if (typeof ack === 'function') ack({ ok: false, error: 'rate-limited' });
        return;
      }
      next();
    });

    const handler = (limiter, fn) => (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : typeof payload === 'function' ? payload : () => {};
      if (limiter && !limiter()) {
        violation();
        return reply({ ok: false, error: 'rate-limited' });
      }
      try {
        fn(typeof payload === 'function' ? undefined : payload, reply);
      } catch (err) {
        console.error('Błąd obsługi zdarzenia:', err);
        reply({ ok: false, error: 'server-error' });
      }
    };

    socket.emit('hello', { nick: nickOf(socket.id), topics: rooms.topicSummary(), iceServers });
    socket.emit('online', io.engine.clientsCount);
    broadcastOnline();

    socket.on('profile:nick', handler(roomLimit, (payload, reply) => {
      const nick = sanitizeNick(payload?.nick);
      if (!nick.ok) return reply(nick);
      users.get(socket.id).nick = nick.value;
      reply({ ok: true, nick: nick.value });
    }));

    socket.on('rooms:topics', handler(null, (_p, reply) => reply({ ok: true, topics: rooms.topicSummary() })));

    socket.on('random:find', handler(roomLimit, (_p, reply) => {
      leaveCurrent(socket, 'skipped');
      const room = rooms.findRandom(socket.id);
      reply({ ok: true, waiting: !room });
      if (!room) return;
      for (const id of room.members) {
        const member = io.sockets.sockets.get(id);
        if (member) enterRoom(member, room);
      }
    }));

    socket.on('random:cancel', handler(null, (_p, reply) => {
      rooms.cancelRandom(socket.id);
      reply({ ok: true });
    }));

    socket.on('room:join-topic', handler(roomLimit, (payload, reply) => {
      const topic = typeof payload?.topic === 'string' ? payload.topic : '';
      if (rooms.roomOf(socket.id)?.id === `topic:${topic}`) return reply({ ok: true });
      leaveCurrent(socket, 'left');
      const result = rooms.joinTopic(socket.id, topic);
      if (!result.ok) return reply(result);
      reply({ ok: true });
      enterRoom(socket, result.room);
    }));

    socket.on('room:create', handler(roomLimit, (payload, reply) => {
      const name = sanitizeRoomName(payload?.name);
      if (!name.ok) return reply(name);
      const limit = sanitizeRoomSize(payload?.limit);
      if (!limit.ok) return reply(limit);
      leaveCurrent(socket, 'left');
      const result = rooms.createPrivate(socket.id, { name: name.value, limit: limit.value });
      if (!result.ok) return reply(result);
      reply({ ok: true, code: result.room.code });
      enterRoom(socket, result.room);
    }));

    socket.on('room:join-code', handler(roomLimit, (payload, reply) => {
      const code = sanitizeCode(payload?.code);
      if (!code.ok) return reply(code);
      const current = rooms.roomOf(socket.id);
      if (current?.code === code.value) return reply({ ok: true });
      leaveCurrent(socket, 'left');
      const result = rooms.joinPrivate(socket.id, code.value);
      if (!result.ok) return reply(result);
      reply({ ok: true });
      enterRoom(socket, result.room);
    }));

    socket.on('room:leave', handler(null, (_p, reply) => {
      leaveCurrent(socket, 'left');
      socket.join('lobby');
      reply({ ok: true });
    }));

    socket.on('message', handler(messageLimit, (payload, reply) => {
      const room = rooms.roomOf(socket.id);
      if (!room) return reply({ ok: false, error: 'no-room' });
      const msg = sanitizeMessage(payload?.text);
      if (!msg.ok) return reply(msg);
      const sentAt = Date.now();
      socket.to(room.id).emit('message', {
        text: msg.value,
        sentAt,
        nick: room.kind === 'random' ? null : nickOf(socket.id),
      });
      reply({ ok: true, sentAt });
    }));

    socket.on('typing', (isTyping) => {
      const room = rooms.roomOf(socket.id);
      if (!room) return;
      socket.to(room.id).emit('typing', {
        nick: room.kind === 'random' ? null : nickOf(socket.id),
        isTyping: isTyping === true,
      });
    });

    // --- wideo 1:1 (WebRTC): serwer tylko przekazuje sygnalizację partnerowi ----
    // Stan zgody trzymany na serwerze: bez akceptacji drugiej strony
    // żadna sygnalizacja (a więc i obraz) nie zostanie przekazana.
    const videoContext = () => {
      const room = rooms.roomOf(socket.id);
      if (room?.kind !== 'random') return null;
      const partner = [...room.members].find((id) => id !== socket.id);
      return partner ? { room, partner } : null;
    };

    socket.on('video:request', handler(videoLimit, (_p, reply) => {
      const ctx = videoContext();
      if (!ctx) return reply({ ok: false, error: 'no-room' });
      const { room, partner } = ctx;
      if (room.video?.state === 'active') return reply({ ok: false, error: 'video-active' });
      if (room.video?.requester === partner) {
        // obie strony poprosiły jednocześnie – traktujemy to jako zgodę
        room.video = { state: 'active' };
        io.to(partner).emit('video:accept');
        return reply({ ok: true, accepted: true });
      }
      room.video = { state: 'pending', requester: socket.id };
      io.to(partner).emit('video:request');
      reply({ ok: true, accepted: false });
    }));

    socket.on('video:accept', handler(videoLimit, (_p, reply) => {
      const ctx = videoContext();
      if (!ctx || ctx.room.video?.requester !== ctx.partner) return reply({ ok: false, error: 'no-request' });
      ctx.room.video = { state: 'active' };
      io.to(ctx.partner).emit('video:accept');
      reply({ ok: true });
    }));

    for (const event of ['video:decline', 'video:end']) {
      socket.on(event, handler(null, (_p, reply) => {
        const ctx = videoContext();
        if (!ctx || !ctx.room.video) return reply({ ok: false, error: 'no-video' });
        ctx.room.video = null;
        io.to(ctx.partner).emit(event);
        reply({ ok: true });
      }));
    }

    socket.on('video:signal', (payload) => {
      if (!signalLimit()) return violation();
      const ctx = videoContext();
      if (ctx?.room.video?.state !== 'active') return;
      const signal = sanitizeSignal(payload);
      if (signal.ok) io.to(ctx.partner).emit('video:signal', signal.value);
    });

    socket.on('disconnect', () => {
      leaveCurrent(socket, 'disconnected');
      users.delete(socket.id);
      connections.release(socket.data.ip);
      broadcastOnline();
    });
  });

  return { rooms, connections };
}

