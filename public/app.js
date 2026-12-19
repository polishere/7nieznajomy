// Gościna – klient (ES module, bez frameworków)
// Wszystkie treści od innych użytkowników wstawiane są przez textContent – brak XSS.
import { io } from '/socket.io/socket.io.esm.min.js';
import { createVideoCall } from '/video.js';

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

const ui = {
  app: $('#app'),
  online: $('#online'),
  onlineCount: $('#online-count'),
  themeToggle: $('#theme-toggle'),
  screens: { lobby: $('#screen-lobby'), searching: $('#screen-searching'), chat: $('#screen-chat') },
  nickForm: $('#nick-form'),
  nick: $('#nick'),
  startRandom: $('#start-random'),
  cancelSearch: $('#cancel-search'),
  topicList: $('#topic-list'),
  tabs: [$('#tab-create'), $('#tab-join')],
  panelCreate: $('#panel-create'),
  panelJoin: $('#panel-join'),
  roomName: $('#room-name'),
  roomLimit: $('#room-limit'),
  roomLimitOut: $('#room-limit-out'),
  roomCode: $('#room-code'),
  back: $('#back'),
  roomAvatar: $('#room-avatar'),
  roomTitle: $('#room-title'),
  roomSubtitle: $('#room-subtitle'),
  invite: $('#invite'),
  inviteDialog: $('#invite-dialog'),
  inviteLink: $('#invite-link'),
  inviteCode: $('#invite-code'),
  copyLink: $('#copy-link'),
  shareLink: $('#share-link'),
  scroller: $('#scroller'),
  messages: $('#messages'),
  typing: $('#typing'),
  typingLabel: $('#typing-label'),
  jump: $('#jump'),
  composer: $('#composer'),
  form: $('#form'),
  input: $('#input'),
  send: $('#send'),
  counter: $('#counter'),
  skip: $('#skip'),
  skipLabel: $('#skip-label'),
  toast: $('#toast'),
};

const ERRORS = {
  'rate-limited': 'Zwolnij trochę – za dużo akcji naraz.',
  'too-long': 'Wiadomość jest za długa (max 1000 znaków).',
  empty: 'Wiadomość jest pusta.',
  'no-room': 'Nie jesteś w żadnej rozmowie.',
  'invalid-nick': 'Ksywka: 2–20 znaków, litery, cyfry, spacja, _ . -',
  'invalid-room-name': 'Nazwa pokoju: 3–40 znaków.',
  'invalid-room-size': 'Limit osób: od 2 do 20.',
  'invalid-code': 'Nieprawidłowy kod pokoju.',
  'not-found': 'Taki pokój nie istnieje (albo wszyscy już wyszli).',
  'room-full': 'Pokój jest pełny.',
  'server-full': 'Serwer jest przeciążony, spróbuj za chwilę.',
  'server-error': 'Coś poszło nie tak po stronie serwera.',
  timeout: 'Serwer nie odpowiada. Sprawdź połączenie.',
  'too-many-connections': 'Za dużo otwartych kart z Twojego adresu.',
};

const timeFmt = new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit' });
const plural = (n, one, few, many) => {
  const rule = new Intl.PluralRules('pl-PL').select(n);
  return `${n} ${rule === 'one' ? one : rule === 'few' ? few : many}`;
};

// ---------------------------------------------------------------- stan
const state = {
  view: 'lobby',
  room: null, // { kind, name, code, limit, count, topic }
  ended: false,
  nick: localStorage.getItem('nick') || '',
  unread: 0,
  lastAuthor: null,
  typers: new Map(),
};

const socket = io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 8000 });

/** emit z potwierdzeniem i timeoutem → Promise */
const request = (event, payload) =>
  socket
    .timeout(6000)
    .emitWithAck(event, payload)
    .catch(() => ({ ok: false, error: 'timeout' }));

// ---------------------------------------------------------------- pomocnicze UI
let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.hidden = false;
  toastTimer = setTimeout(() => (ui.toast.hidden = true), 3200);
}
const showError = (res) => toast(ERRORS[res?.error] ?? 'Nieznany błąd.');

function transition(fn) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const t = document.startViewTransition(fn);
    t.ready.catch(() => {}); // przerwane przejście nie jest błędem
  } else fn();
}

function setView(view) {
  if (state.view === view) return;
  if (view !== 'chat') video?.setAvailable(false);
  state.view = view;
  transition(() => {
    ui.app.dataset.view = view;
    for (const [name, node] of Object.entries(ui.screens)) node.hidden = name !== view;
    ui.composer.hidden = view !== 'chat';
    if (view === 'chat') ui.input.focus();
    if (view === 'lobby') {
      socket.emit('rooms:topics', (res) => res?.ok && renderTopics(res.topics));
      if (location.hash) history.replaceState(null, '', location.pathname);
    }
  });
}

const hue = (str) => [...str].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 7);
const initials = (nick) => {
  const parts = nick.split(/[\s_.-]+/u).filter(Boolean);
  const chars = parts.length > 1 ? parts.slice(0, 2).map((p) => [...p][0]) : [...nick].slice(0, 2);
  return chars.join('').toUpperCase();
};

const isNearBottom = () => ui.scroller.scrollHeight - ui.scroller.scrollTop - ui.scroller.clientHeight < 120;
function scrollToBottom(force = false) {
  if (force || isNearBottom()) {
    requestAnimationFrame(() => ui.scroller.scrollTo({ top: ui.scroller.scrollHeight }));
    ui.jump.hidden = true;
  } else {
    ui.jump.hidden = false;
  }
}

// ---------------------------------------------------------------- renderowanie
function renderTopics(topics) {
  ui.topicList.replaceChildren(
    ...topics.map((t) => {
      const full = t.count >= t.limit;
      const btn = el(
        'button',
        { className: 'topic-btn', type: 'button', disabled: full, title: full ? 'Pokój pełny' : `Dołącz: ${t.name}` },
        el('span', { className: 'emoji', ariaHidden: 'true', textContent: t.emoji }),
        el('span', {}, el('strong', { textContent: t.name }), el('small', { textContent: t.description })),
        el('span', { className: 'count', textContent: `${t.count}/${t.limit}` }),
      );
      if (t.count > 0) btn.dataset.active = '';
      btn.addEventListener('click', () => joinTopic(t.id));
      return el('li', {}, btn);
    }),
  );
}

function renderRoomHeader() {
  const room = state.room;
  if (!room) return;
  const group = room.kind !== 'random';
  ui.roomTitle.textContent = room.name;
  ui.roomAvatar.textContent = room.kind === 'random' ? '🎲' : room.kind === 'private' ? '🔒' : room.emoji ?? '#';
  ui.roomSubtitle.textContent = state.ended
    ? 'Rozmowa zakończona'
    : group
      ? `${plural(room.count, 'osoba', 'osoby', 'osób')} z ${room.limit} · jako ${state.nick}`
      : 'Anonimowa rozmowa 1:1';
  ui.invite.hidden = room.kind !== 'private';
  video.setAvailable(room.kind === 'random' && !state.ended);
  ui.skipLabel.textContent = group ? 'Wyjdź' : state.ended ? 'Następny' : 'Rozłącz';
  ui.input.disabled = state.ended;
  ui.input.placeholder = state.ended ? 'Rozmowa zakończona' : 'Napisz wiadomość…';
  updateSendState();
}

function addSystem(text) {
  ui.messages.append(el('li', { className: 'system', textContent: text }));
  state.lastAuthor = null;
  scrollToBottom();
}

function addMessage({ text, sentAt, nick, mine = false }) {
  const group = state.room?.kind !== 'random';
  const author = mine ? '__me__' : nick ?? '__stranger__';
  const cont = state.lastAuthor === author;
  state.lastAuthor = author;

  const li = el('li', {
    className: ['msg', mine && 'msg-me', !group && 'msg-random', cont && 'msg-cont'].filter(Boolean).join(' '),
  });
  if (!mine && group && nick) {
    li.style.setProperty('--hue', hue(nick));
    li.append(el('span', { className: 'msg-avatar', ariaHidden: 'true', textContent: initials(nick) }));
    if (!cont) li.append(el('span', { className: 'msg-author', textContent: nick }));
  }
  const time = el('time', { dateTime: new Date(sentAt).toISOString(), textContent: timeFmt.format(sentAt) });
  li.append(el('div', { className: 'bubble' }, text, time));
  ui.messages.append(li);

  if (!mine && document.hidden) {
    state.unread++;
    updateTitle();
  }
  scrollToBottom(mine);
  return li;
}

function addEndCard(title, actions) {
  const card = el(
    'li',
    { className: 'system-card' },
    el('strong', { textContent: title }),
    el('div', { className: 'actions' }, ...actions.map(([label, cls, fn]) => {
      const b = el('button', { className: `btn ${cls}`, type: 'button', textContent: label });
      b.addEventListener('click', fn);
      return b;
    })),
  );
  ui.messages.append(card);
  state.lastAuthor = null;
  scrollToBottom(true);
  return card;
}

function renderTyping() {
  const names = [...state.typers.keys()];
  ui.typing.hidden = names.length === 0;
  if (!names.length) return;
  const label =
    state.room?.kind === 'random'
      ? 'Nieznajomy pisze…'
      : names.length === 1
        ? `${names[0]} pisze…`
        : names.length === 2
          ? `${names[0]} i ${names[1]} piszą…`
          : 'Kilka osób pisze…';
  ui.typingLabel.textContent = label;
  ui.typing.setAttribute('aria-label', label);
  scrollToBottom();
}

function updateTitle() {
  document.title = state.unread ? `(${state.unread}) Gościna` : 'Gościna · czat z nieznajomym';
}

function updateSendState() {
  const len = ui.input.value.trim().length;
  ui.send.disabled = state.ended || !state.room || len === 0;
  const raw = ui.input.value.length;
  ui.counter.textContent = raw > 800 ? `${raw}/1000` : '';
  ui.counter.toggleAttribute('data-warn', raw > 950);
}

// ---------------------------------------------------------------- akcje
function enterChat(room) {
  state.room = room;
  state.ended = false;
  state.typers.clear();
  state.lastAuthor = null;
  ui.messages.replaceChildren();
  renderTyping();
  renderRoomHeader();
  setView('chat');

  if (room.kind === 'random') addSystem('Połączono z nieznajomym. Przywitaj się! 👋');
  else addSystem(`Dołączyłeś do „${room.name}” jako ${state.nick}.`);

  if (room.kind === 'private') {
    history.replaceState(null, '', `#/p/${room.code}`);
    if (room.isOwner) setTimeout(openInvite, 350);
  } else if (location.hash) {
    history.replaceState(null, '', location.pathname);
  }
}

async function findRandom() {
  state.room = null;
  setView('searching');
  const res = await request('random:find');
  if (!res.ok) {
    showError(res);
    setView('lobby');
  }
}

async function joinTopic(topic) {
  const res = await request('room:join-topic', { topic });
  if (!res.ok) showError(res);
}

async function joinCode(code) {
  const res = await request('room:join-code', { code });
  if (!res.ok) {
    showError(res);
    if (location.hash) history.replaceState(null, '', location.pathname);
  }
  return res;
}

async function leaveRoom() {
  await request('room:leave');
  state.room = null;
  setView('lobby');
}

function endRandom(reason) {
  state.ended = true;
  state.typers.clear();
  renderTyping();
  renderRoomHeader();
  const title = {
    left: 'Nieznajomy zakończył rozmowę.',
    skipped: 'Nieznajomy przeszedł dalej.',
    disconnected: 'Nieznajomy się rozłączył.',
  }[reason] ?? 'Rozmowa zakończona.';
  addEndCard(title, [
    ['Szukaj kolejnej osoby', 'btn-primary', findRandom],
    ['Wróć do lobby', 'btn-ghost', () => { state.room = null; setView('lobby'); }],
  ]);
}

// przycisk Rozłącz/Wyjdź wymaga potwierdzenia (2 kliknięcia lub 2×Esc)
let armTimer;
function skipOrLeave() {
  if (!state.room) return;
  if (state.room.kind === 'random' && state.ended) return findRandom();
  if (!ui.skip.hasAttribute('data-armed')) {
    ui.skip.dataset.armed = '';
    ui.skipLabel.textContent = 'Na pewno?';
    clearTimeout(armTimer);
    armTimer = setTimeout(disarm, 2500);
    return;
  }
  disarm();
  if (state.room.kind === 'random') {
    request('room:leave');
    state.ended = true;
    renderRoomHeader();
    addEndCard('Zakończyłeś rozmowę.', [
      ['Szukaj kolejnej osoby', 'btn-primary', findRandom],
      ['Wróć do lobby', 'btn-ghost', () => { state.room = null; setView('lobby'); }],
    ]);
  } else {
    leaveRoom();
  }
}
function disarm() {
  clearTimeout(armTimer);
  delete ui.skip.dataset.armed;
  renderRoomHeader();
}

async function sendMessage() {
  const text = ui.input.value.trim();
  if (!text || !state.room || state.ended) return;
  ui.input.value = '';
  updateSendState();
  stopTyping();

  const bubble = addMessage({ text, sentAt: Date.now(), mine: true });
  bubble.classList.add('pending');
  const res = await request('message', { text });
  bubble.classList.remove('pending');
  if (!res.ok) {
    bubble.classList.add('failed');
    bubble.title = ERRORS[res.error] ?? 'Nie wysłano';
    showError(res);
  }
}

// wskaźnik pisania – wysyłany najwyżej co 2 s
let typingSentAt = 0;
let typingIdle;
function notifyTyping() {
  const now = Date.now();
  if (now - typingSentAt > 2000) {
    socket.emit('typing', true);
    typingSentAt = now;
  }
  clearTimeout(typingIdle);
  typingIdle = setTimeout(stopTyping, 3000);
}
function stopTyping() {
  clearTimeout(typingIdle);
  if (typingSentAt) socket.emit('typing', false);
  typingSentAt = 0;
}

function inviteUrl() {
  return `${location.origin}/#/p/${state.room.code}`;
}
function openInvite() {
  if (state.room?.kind !== 'private') return;
  ui.inviteLink.value = inviteUrl();
  ui.inviteCode.textContent = state.room.code;
  ui.shareLink.hidden = !navigator.share;
  ui.inviteDialog.showModal();
  ui.inviteLink.select();
}

function codeFromInput(value) {
  const v = value.trim();
  const match = v.match(/#\/p\/([a-z0-9]+)/i);
  return (match ? match[1] : v).toLowerCase();
}

async function saveNick(value, { silent = false } = {}) {
  const res = await request('profile:nick', { nick: value });
  if (!res.ok) {
    if (!silent) showError(res);
    return false;
  }
  state.nick = res.nick;
  ui.nick.value = res.nick;
  localStorage.setItem('nick', res.nick);
  if (!silent) toast(`Ksywka zapisana: ${res.nick}`);
  return true;
}

// ---------------------------------------------------------------- wideo 1:1
const video = createVideoCall({
  socket,
  toast,
  system: addSystem,
  card: addEndCard,
  canUse: () => state.room?.kind === 'random' && !state.ended && state.view === 'chat',
});

// ---------------------------------------------------------------- motyw
const THEMES = ['system', 'light', 'dark'];
const THEME_LABEL = { system: 'systemowy', light: 'jasny', dark: 'ciemny' };
function applyTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const label = `Motyw: ${THEME_LABEL[theme]}`;
  ui.themeToggle.setAttribute('aria-label', label);
  ui.themeToggle.title = label;
}
let theme = localStorage.getItem('theme') || 'system';
applyTheme(theme);
ui.themeToggle.addEventListener('click', () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  localStorage.setItem('theme', theme);
  transition(() => applyTheme(theme));
  toast(`Motyw: ${THEME_LABEL[theme]}`);
});

// ---------------------------------------------------------------- zdarzenia gniazda
socket.on('connect', async () => {
  ui.online.dataset.status = 'online';
  if (state.nick) await saveNick(state.nick, { silent: true });
  // zerwane połączenie = utracony pokój po stronie serwera
  if (state.view !== 'lobby') {
    const code = state.room?.kind === 'private' ? state.room.code : null;
    state.room = null;
    setView('lobby');
    if (code) joinCode(code);
    else toast('Połączenie zostało wznowione.');
  }
  const hashCode = location.hash.match(/^#\/p\/([a-z0-9]+)$/i)?.[1];
  if (hashCode && state.view === 'lobby') joinCode(hashCode.toLowerCase());
});

socket.on('connect_error', (err) => {
  ui.online.dataset.status = 'offline';
  ui.onlineCount.textContent = 'offline';
  if (ERRORS[err.message]) toast(ERRORS[err.message]);
});

socket.on('disconnect', () => {
  ui.online.dataset.status = 'offline';
  ui.onlineCount.textContent = 'offline';
  if (state.view === 'chat') addSystem('Utracono połączenie z serwerem. Łączę ponownie…');
});

socket.on('hello', ({ nick, topics, iceServers }) => {
  video.setIceServers(iceServers);
  if (!state.nick) {
    state.nick = nick;
    ui.nick.placeholder = nick;
  }
  if (!ui.nick.value) ui.nick.value = state.nick;
  renderTopics(topics);
});

socket.on('online', (n) => {
  ui.onlineCount.textContent = `${n} online`;
});

socket.on('rooms:topics', renderTopics);

socket.on('room:joined', ({ room, nick }) => {
  state.nick = nick;
  enterChat(room);
});

socket.on('room:presence', ({ event, nick, count }) => {
  if (!state.room) return;
  state.room.count = count;
  renderRoomHeader();
  addSystem(event === 'join' ? `${nick} dołącza do rozmowy` : `${nick} wychodzi`);
  if (event === 'leave' && state.typers.delete(nick)) renderTyping();
});

socket.on('room:closed', ({ reason }) => {
  if (state.room?.kind === 'random') endRandom(reason);
});

socket.on('message', (msg) => {
  if (!state.room || state.ended) return;
  const who = msg.nick ?? 'Nieznajomy';
  clearTimeout(state.typers.get(who));
  if (state.typers.delete(who)) renderTyping();
  addMessage(msg);
});

socket.on('typing', ({ nick, isTyping }) => {
  const who = nick ?? 'Nieznajomy';
  clearTimeout(state.typers.get(who));
  if (isTyping) state.typers.set(who, setTimeout(() => { state.typers.delete(who); renderTyping(); }, 4000));
  else state.typers.delete(who);
  renderTyping();
});

// ---------------------------------------------------------------- zdarzenia DOM
ui.startRandom.addEventListener('click', findRandom);
ui.cancelSearch.addEventListener('click', () => {
  socket.emit('random:cancel');
  setView('lobby');
});
ui.back.addEventListener('click', () => {
  if (state.room && !state.ended) request('room:leave');
  state.room = null;
  setView('lobby');
});
ui.skip.addEventListener('click', skipOrLeave);
ui.invite.addEventListener('click', openInvite);
ui.jump.addEventListener('click', () => scrollToBottom(true));
ui.scroller.addEventListener('scroll', () => { if (isNearBottom()) ui.jump.hidden = true; }, { passive: true });

ui.copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(ui.inviteLink.value);
    ui.copyLink.textContent = 'Skopiowano ✓';
    setTimeout(() => (ui.copyLink.textContent = 'Kopiuj'), 1800);
  } catch {
    ui.inviteLink.select();
    toast('Skopiuj link ręcznie (Ctrl+C).');
  }
});
ui.shareLink.addEventListener('click', () =>
  navigator.share?.({ title: `Gościna – ${state.room?.name}`, url: inviteUrl() }).catch(() => {}),
);

ui.nickForm.addEventListener('submit', (e) => {
  e.preventDefault();
  saveNick(ui.nick.value);
});

// zakładki Utwórz / Dołącz (wzorzec ARIA tabs)
ui.tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(i));
  tab.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = (i + 1) % ui.tabs.length;
      selectTab(next);
      ui.tabs[next].focus();
    }
  });
});
function selectTab(index) {
  ui.tabs.forEach((tab, i) => {
    const selected = i === index;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  ui.panelCreate.hidden = index !== 0;
  ui.panelJoin.hidden = index !== 1;
}

ui.roomLimit.addEventListener('input', () => (ui.roomLimitOut.value = ui.roomLimit.value));
ui.panelCreate.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await request('room:create', { name: ui.roomName.value, limit: Number(ui.roomLimit.value) });
  if (!res.ok) showError(res);
  else ui.roomName.value = '';
});
ui.panelJoin.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await joinCode(codeFromInput(ui.roomCode.value));
  if (res.ok) ui.roomCode.value = '';
});

ui.form.addEventListener('submit', (e) => {
  e.preventDefault();
  sendMessage();
});
ui.input.addEventListener('input', () => {
  updateSendState();
  if (ui.input.value.trim()) notifyTyping();
});
ui.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendMessage();
  }
});
ui.input.addEventListener('blur', stopTyping);

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || ui.inviteDialog.open) return;
  if (state.view === 'chat') skipOrLeave();
  else if (state.view === 'searching') ui.cancelSearch.click();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    state.unread = 0;
    updateTitle();
  }
});

window.addEventListener('hashchange', () => {
  const code = location.hash.match(/^#\/p\/([a-z0-9]+)$/i)?.[1];
  if (code && state.room?.code !== code.toLowerCase()) joinCode(code.toLowerCase());
});
