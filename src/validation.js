/** Walidacja i normalizacja wszystkiego, co przychodzi od klienta. */

export const LIMITS = Object.freeze({
  messageLength: 1000,
  nickMin: 2,
  nickMax: 20,
  roomNameMin: 3,
  roomNameMax: 40,
  roomSizeMin: 2,
  roomSizeMax: 20,
  codeLength: 10,
});

// Znaki sterujące (poza \n i \t), znaki formatujące bidi oraz zero-width,
// które mogą służyć do podszywania się lub psucia układu.
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const NICK_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u;
const ROOM_NAME_RE = /^[\p{L}\p{N}\p{P}\p{Zs}\p{Emoji_Presentation}]+$/u;
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // bez mylących znaków (0/o, 1/l/i)
const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${LIMITS.codeLength}}$`);

const clean = (value) =>
  typeof value === 'string' ? value.normalize('NFC').replace(CONTROL_CHARS, '') : '';

const collapseSpaces = (value) => value.replace(/\s+/g, ' ').trim();

export function sanitizeMessage(value) {
  const text = clean(value)
    .replace(/\r\n?/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  if (!text) return { ok: false, error: 'empty' };
  if (text.length > LIMITS.messageLength) return { ok: false, error: 'too-long' };
  return { ok: true, value: text };
}

export function sanitizeNick(value) {
  const nick = collapseSpaces(clean(value));
  if (nick.length < LIMITS.nickMin || nick.length > LIMITS.nickMax || !NICK_RE.test(nick)) {
    return { ok: false, error: 'invalid-nick' };
  }
  return { ok: true, value: nick };
}

export function sanitizeRoomName(value) {
  const name = collapseSpaces(clean(value));
  if (name.length < LIMITS.roomNameMin || name.length > LIMITS.roomNameMax || !ROOM_NAME_RE.test(name)) {
    return { ok: false, error: 'invalid-room-name' };
  }
  return { ok: true, value: name };
}

export function sanitizeRoomSize(value) {
  const size = Number(value);
  if (!Number.isInteger(size) || size < LIMITS.roomSizeMin || size > LIMITS.roomSizeMax) {
    return { ok: false, error: 'invalid-room-size' };
  }
  return { ok: true, value: size };
}

export function sanitizeCode(value) {
  const code = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return CODE_RE.test(code) ? { ok: true, value: code } : { ok: false, error: 'invalid-code' };
}

/** Kod pokoju z kryptograficznego RNG (31^10 ≈ 8·10^14 kombinacji). */
export function generateCode(randomBytes) {
  const bytes = randomBytes(LIMITS.codeLength * 2);
  let code = '';
  // odrzucanie próbek eliminuje obciążenie modulo
  const max = 256 - (256 % CODE_ALPHABET.length);
  for (const byte of bytes) {
    if (byte >= max) continue;
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    if (code.length === LIMITS.codeLength) return code;
  }
  return generateCode(randomBytes);
}

export function randomGuestNick(randomInt) {
  return `Gość-${randomInt(1000, 10000)}`;
}

/**
 * Wiadomość sygnalizacyjna WebRTC (offer/answer/candidate).
 * Przepuszczamy tylko znane pola o ograniczonej długości.
 */
export function sanitizeSignal(value) {
  if (!value || typeof value !== 'object') return { ok: false, error: 'invalid-signal' };
  const { type } = value;
  if ((type === 'offer' || type === 'answer') && typeof value.sdp === 'string' && value.sdp.length <= 30_000) {
    return { ok: true, value: { type, sdp: value.sdp } };
  }
  if (type === 'candidate') {
    const c = value.candidate;
    if (c === null) return { ok: true, value: { type, candidate: null } }; // koniec kandydatów
    if (
      c && typeof c === 'object' &&
      typeof c.candidate === 'string' && c.candidate.length <= 1000 &&
      (c.sdpMid == null || (typeof c.sdpMid === 'string' && c.sdpMid.length <= 64)) &&
      (c.sdpMLineIndex == null || (Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 64))
    ) {
      return {
        ok: true,
        value: { type, candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } },
      };
    }
  }
  return { ok: false, error: 'invalid-signal' };
}

/** Serwery ICE z env `ICE_SERVERS` (JSON) – np. własny TURN. */
export function parseIceServers(raw) {
  const fallback = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (!raw) return fallback;
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) throw new Error('nie jest tablicą');
    return list
      .filter((s) => s && (typeof s.urls === 'string' || Array.isArray(s.urls)))
      .map(({ urls, username, credential }) => ({ urls, ...(username && { username }), ...(credential && { credential }) }));
  } catch (err) {
    console.warn('Nieprawidłowe ICE_SERVERS, używam domyślnych STUN:', err.message);
    return fallback;
  }
}
