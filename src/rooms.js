import { randomBytes, randomUUID } from 'node:crypto';
import { generateCode } from './validation.js';

export const TOPIC_ROOMS = Object.freeze([
  { id: 'ogolny', name: 'Ogólny', emoji: '💬', description: 'Rozmowy o wszystkim i o niczym' },
  { id: 'muzyka', name: 'Muzyka', emoji: '🎧', description: 'Co teraz grasz?' },
  { id: 'gry', name: 'Gry', emoji: '🎮', description: 'PC, konsole, planszówki' },
  { id: 'filmy', name: 'Filmy i seriale', emoji: '🎬', description: 'Bez spoilerów!' },
  { id: 'sport', name: 'Sport', emoji: '⚽', description: 'Wyniki, transfery, trening' },
  { id: 'nauka', name: 'Nauka i tech', emoji: '🧪', description: 'AI, kosmos, programowanie' },
]);

export const TOPIC_ROOM_LIMIT = 50;
export const MAX_PRIVATE_ROOMS = 5000;

/**
 * Stan pokoi niezależny od transportu (łatwy do testów).
 * Każdy użytkownik może być w co najwyżej jednym pokoju lub w kolejce losowania.
 */
export class RoomManager {
  /** @type {Map<string, Room>} */
  #rooms = new Map();
  /** @type {Map<string, string>} userId -> roomId */
  #membership = new Map();
  /** @type {Set<string>} kolejka losowania 1:1 (FIFO) */
  #queue = new Set();
  /** @type {Map<string, string>} kod prywatny -> roomId */
  #codes = new Map();
  #randomBytes;

  constructor({ randomBytes: rb = randomBytes } = {}) {
    this.#randomBytes = rb;
    for (const topic of TOPIC_ROOMS) {
      this.#rooms.set(`topic:${topic.id}`, {
        id: `topic:${topic.id}`,
        kind: 'topic',
        name: topic.name,
        limit: TOPIC_ROOM_LIMIT,
        members: new Set(),
        persistent: true,
      });
    }
  }

  roomOf(userId) {
    const id = this.#membership.get(userId);
    return id ? this.#rooms.get(id) : null;
  }

  isWaiting(userId) {
    return this.#queue.has(userId);
  }

  get waitingCount() {
    return this.#queue.size;
  }

  get privateRoomCount() {
    return this.#codes.size;
  }

  topicSummary() {
    return TOPIC_ROOMS.map((t) => ({
      ...t,
      count: this.#rooms.get(`topic:${t.id}`).members.size,
      limit: TOPIC_ROOM_LIMIT,
    }));
  }

  /**
   * Opuszcza bieżący pokój/kolejkę. Zwraca informację potrzebną transportowi:
   * `{ room, closed }` – jeśli pokój został zamknięty (np. rozmowa 1:1),
   * pozostali członkowie (`remaining`) powinni zostać powiadomieni.
   */
  leave(userId) {
    this.#queue.delete(userId);
    const room = this.roomOf(userId);
    if (!room) return null;

    room.members.delete(userId);
    this.#membership.delete(userId);

    const remaining = [...room.members];
    let closed = false;
    if (room.kind === 'random') {
      // rozmowa 1:1 kończy się, gdy ktokolwiek wyjdzie
      for (const other of remaining) this.#membership.delete(other);
      room.members.clear();
      closed = true;
    }
    if (!room.persistent && room.members.size === 0) {
      this.#rooms.delete(room.id);
      if (room.code) this.#codes.delete(room.code);
    }
    return { room, remaining, closed };
  }

  /** Losowanie 1:1. Zwraca pokój, jeśli udało się kogoś dobrać. */
  findRandom(userId) {
    for (const candidate of this.#queue) {
      if (candidate === userId) continue;
      this.#queue.delete(candidate);
      const room = {
        id: `random:${randomUUID()}`,
        kind: 'random',
        name: 'Nieznajomy',
        limit: 2,
        members: new Set([candidate, userId]),
        persistent: false,
      };
      this.#rooms.set(room.id, room);
      this.#membership.set(candidate, room.id);
      this.#membership.set(userId, room.id);
      return room;
    }
    this.#queue.add(userId);
    return null;
  }

  cancelRandom(userId) {
    return this.#queue.delete(userId);
  }

  joinTopic(userId, topicId) {
    const room = this.#rooms.get(`topic:${topicId}`);
    if (!room || room.kind !== 'topic') return { ok: false, error: 'not-found' };
    return this.#join(userId, room);
  }

  createPrivate(userId, { name, limit }) {
    if (this.#codes.size >= MAX_PRIVATE_ROOMS) return { ok: false, error: 'server-full' };
    let code;
    do code = generateCode(this.#randomBytes);
    while (this.#codes.has(code));

    const room = {
      id: `private:${randomUUID()}`,
      kind: 'private',
      name,
      limit,
      code,
      owner: userId,
      members: new Set(),
      persistent: false,
      createdAt: Date.now(),
    };
    this.#rooms.set(room.id, room);
    this.#codes.set(code, room.id);
    return this.#join(userId, room);
  }

  joinPrivate(userId, code) {
    const room = this.#rooms.get(this.#codes.get(code));
    if (!room) return { ok: false, error: 'not-found' };
    return this.#join(userId, room);
  }

  #join(userId, room) {
    if (room.members.has(userId)) return { ok: true, room };
    if (room.members.size >= room.limit) {
      // pusty pokój prywatny utworzony przed chwilą nie może być "pełny"
      return { ok: false, error: 'room-full' };
    }
    room.members.add(userId);
    this.#membership.set(userId, room.id);
    return { ok: true, room };
  }
}
