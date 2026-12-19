import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  generateCode, sanitizeCode, sanitizeMessage, sanitizeNick, sanitizeRoomName, sanitizeRoomSize,
} from '../src/validation.js';

test('wiadomość: przycinanie, znaki sterujące, limity', () => {
  assert.deepEqual(sanitizeMessage('  hej  '), { ok: true, value: 'hej' });
  assert.equal(sanitizeMessage('a\u202Eb\u0000c').value, 'abc');
  assert.equal(sanitizeMessage('a\n\n\n\n\n\nb').value, 'a\n\n\nb');
  assert.equal(sanitizeMessage('   ').error, 'empty');
  assert.equal(sanitizeMessage(42).error, 'empty');
  assert.equal(sanitizeMessage({ toString: () => 'x' }).error, 'empty');
  assert.equal(sanitizeMessage('x'.repeat(1001)).error, 'too-long');
  assert.equal(sanitizeMessage('<img src=x onerror=alert(1)>').ok, true, 'HTML jest tylko tekstem – escapuje klient');
});

test('ksywka', () => {
  assert.equal(sanitizeNick('  Zażółć  Gęślą ').value, 'Zażółć Gęślą');
  assert.equal(sanitizeNick('a').ok, false);
  assert.equal(sanitizeNick('<script>').ok, false);
  assert.equal(sanitizeNick('x'.repeat(21)).ok, false);
  assert.equal(sanitizeNick('Ad\u200Bmin').value, 'Admin');
  assert.equal(sanitizeNick(['tablica']).ok, false);
});

test('nazwa i rozmiar pokoju', () => {
  assert.equal(sanitizeRoomName('Ekipa z działu 🎉').ok, true);
  assert.equal(sanitizeRoomName('ab').ok, false);
  assert.equal(sanitizeRoomName('<b>bold</b>').ok, false);
  assert.equal(sanitizeRoomSize(2).ok, true);
  assert.equal(sanitizeRoomSize('20').value, 20);
  assert.equal(sanitizeRoomSize(1).ok, false);
  assert.equal(sanitizeRoomSize(2.5).ok, false);
  assert.equal(sanitizeRoomSize(1e9).ok, false);
});

test('kody pokoi są losowe i poprawne', () => {
  const codes = new Set(Array.from({ length: 2000 }, () => generateCode(randomBytes)));
  assert.equal(codes.size, 2000);
  for (const c of codes) assert.equal(sanitizeCode(c).ok, true);
  assert.equal(sanitizeCode('ABCDEFGHJK').ok, true, 'wielkość liter bez znaczenia');
  assert.equal(sanitizeCode('../../etc').ok, false);
  assert.equal(sanitizeCode('o0o0o0o0o0').ok, false);
});

test('sygnalizacja WebRTC i konfiguracja ICE', async () => {
  const { sanitizeSignal, parseIceServers } = await import('../src/validation.js');
  assert.equal(sanitizeSignal({ type: 'offer', sdp: 'x'.repeat(30_001) }).ok, false);
  assert.equal(sanitizeSignal({ type: 'hack', sdp: 'x' }).ok, false);
  assert.equal(sanitizeSignal({ type: 'candidate', candidate: { candidate: 1 } }).ok, false);
  assert.equal(sanitizeSignal({ type: 'candidate', candidate: null }).ok, true);
  assert.equal(sanitizeSignal(null).ok, false);
  assert.equal(parseIceServers('').length, 1);
  assert.equal(parseIceServers('nie-json').length, 1);
  const turn = parseIceServers('[{"urls":"turn:t.example:3478","username":"u","credential":"p","x":1}]');
  assert.deepEqual(turn, [{ urls: 'turn:t.example:3478', username: 'u', credential: 'p' }]);
});
