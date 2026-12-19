import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../src/rooms.js';

test('losowanie 1:1 łączy w pary FIFO', () => {
  const m = new RoomManager();
  assert.equal(m.findRandom('a'), null);
  assert.equal(m.findRandom('a'), null, 'ponowne szukanie nie łączy z samym sobą');
  assert.equal(m.waitingCount, 1);
  const room = m.findRandom('b');
  assert.deepEqual([...room.members].sort(), ['a', 'b']);
  assert.equal(m.roomOf('a'), room);
  assert.equal(m.waitingCount, 0);
});

test('wyjście z rozmowy 1:1 zamyka pokój dla obu', () => {
  const m = new RoomManager();
  m.findRandom('a');
  m.findRandom('b');
  const { closed, remaining } = m.leave('a');
  assert.equal(closed, true);
  assert.deepEqual(remaining, ['b']);
  assert.equal(m.roomOf('b'), null);
  assert.equal(m.leave('b'), null);
});

test('anulowanie i rozłączenie usuwa z kolejki', () => {
  const m = new RoomManager();
  m.findRandom('a');
  m.leave('a');
  assert.equal(m.findRandom('b'), null, 'a nie jest już w kolejce');
});

test('pokoje tematyczne', () => {
  const m = new RoomManager();
  assert.equal(m.joinTopic('a', 'muzyka').ok, true);
  assert.equal(m.joinTopic('b', 'muzyka').ok, true);
  assert.equal(m.joinTopic('c', 'nie-ma').error, 'not-found');
  assert.equal(m.joinTopic('c', '__proto__').error, 'not-found');
  assert.equal(m.topicSummary().find((t) => t.id === 'muzyka').count, 2);
  const { closed } = m.leave('a');
  assert.equal(closed, false);
  assert.equal(m.topicSummary().find((t) => t.id === 'muzyka').count, 1);
});

test('pokoje prywatne: limit, kod, sprzątanie', () => {
  const m = new RoomManager();
  const { room } = m.createPrivate('owner', { name: 'Test', limit: 2 });
  assert.match(room.code, /^[a-z2-9]{10}$/);
  assert.equal(m.joinPrivate('x', room.code).ok, true);
  assert.equal(m.joinPrivate('y', room.code).error, 'room-full');
  assert.equal(m.joinPrivate('y', 'zzzzzzzzzz').error, 'not-found');
  m.leave('owner');
  assert.equal(m.privateRoomCount, 1);
  m.leave('x');
  assert.equal(m.privateRoomCount, 0, 'pusty pokój znika');
  assert.equal(m.joinPrivate('y', room.code).error, 'not-found');
});
