// Wideo 1:1 przez WebRTC. Obraz i dźwięk płyną bezpośrednio między
// przeglądarkami (szyfrowane DTLS-SRTP); serwer przekazuje tylko sygnalizację.

const REQUEST_TIMEOUT_MS = 30_000;
const MEDIA = {
  audio: { echoCancellation: true, noiseSuppression: true },
  video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
};

const MEDIA_ERRORS = {
  NotAllowedError: 'Brak zgody na kamerę/mikrofon. Zmień uprawnienia w przeglądarce.',
  NotFoundError: 'Nie znaleziono kamery ani mikrofonu.',
  NotReadableError: 'Kamera jest używana przez inną aplikację.',
  OverconstrainedError: 'Kamera nie obsługuje wymaganych ustawień.',
};

/**
 * @param {object} deps
 * @param {import('socket.io-client').Socket} deps.socket
 * @param {(msg: string) => void} deps.toast
 * @param {(text: string) => void} deps.system  – komunikat w oknie czatu
 * @param {(title: string, actions: Array) => HTMLElement} deps.card – karta z przyciskami
 * @param {() => boolean} deps.canUse – czy jesteśmy w aktywnej rozmowie 1:1
 */
export function createVideoCall({ socket, toast, system, card, canUse }) {
  const $ = (s) => document.querySelector(s);
  const ui = {
    btn: $('#video-btn'),
    btnLabel: $('#video-btn-label'),
    stage: $('#video-stage'),
    remote: $('#remote-video'),
    local: $('#local-video'),
    shield: $('#video-shield'),
    reveal: $('#reveal'),
    status: $('#video-status'),
    mic: $('#toggle-mic'),
    cam: $('#toggle-cam'),
    hangup: $('#hangup'),
  };

  /** idle | requesting | incoming | connecting | live */
  let state = 'idle';
  let iceServers = [];
  let pc = null;
  let localStream = null;
  let pendingCandidates = [];
  let requestTimer = null;
  let inviteCard = null;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.RTCPeerConnection);

  const setState = (next) => {
    state = next;
    ui.stage.dataset.state = next;
    ui.stage.hidden = !['requesting', 'connecting', 'live'].includes(next);
    const active = next !== 'idle' && next !== 'incoming';
    ui.btn.setAttribute('aria-pressed', String(active));
    ui.btnLabel.textContent = next === 'requesting' ? 'Anuluj' : active ? 'Zakończ' : 'Wideo';
    ui.status.hidden = next === 'live';
    ui.status.textContent = next === 'requesting' ? 'Czekam na zgodę rozmówcy…' : 'Łączenie wideo…';
  };

  async function startLocalMedia() {
    if (localStream) return localStream;
    localStream = await navigator.mediaDevices.getUserMedia(MEDIA);
    ui.local.srcObject = localStream;
    syncToggles();
    return localStream;
  }

  function createPeer() {
    pc = new RTCPeerConnection({ iceServers });
    for (const track of localStream.getTracks()) pc.addTrack(track, localStream);

    pc.onicecandidate = ({ candidate }) =>
      socket.emit('video:signal', { type: 'candidate', candidate: candidate ? candidate.toJSON() : null });

    pc.ontrack = ({ streams: [stream] }) => {
      if (ui.remote.srcObject !== stream) ui.remote.srcObject = stream;
    };

    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === 'connected') setState('live');
      if (pc.connectionState === 'failed') {
        toast('Nie udało się zestawić wideo – sieć blokuje połączenie bezpośrednie (potrzebny serwer TURN).');
        hangup(true);
      }
    };
  }

  async function flushCandidates() {
    for (const c of pendingCandidates) await pc.addIceCandidate(c).catch(() => {});
    pendingCandidates = [];
  }

  function mediaError(err) {
    toast(MEDIA_ERRORS[err?.name] ?? 'Nie udało się uruchomić kamery.');
  }

  // ------------------------------------------------------------ akcje
  async function request() {
    if (!supported) {
      toast('Wideo wymaga połączenia HTTPS (lub localhost) i nowoczesnej przeglądarki.');
      return;
    }
    if (!canUse() || state !== 'idle') return;
    try {
      await startLocalMedia();
    } catch (err) {
      return mediaError(err);
    }
    if (!canUse()) return cleanup();
    setState('requesting');
    const res = await socket.timeout(5000).emitWithAck('video:request').catch(() => ({ ok: false }));
    if (!res.ok) {
      toast('Nie udało się wysłać propozycji wideo.');
      return cleanup();
    }
    if (res.accepted) {
      // rozmówca w tej samej chwili poprosił o wideo – on wyśle ofertę
      removeInvite();
      setState('connecting');
      createPeer();
      return;
    }
    system('Wysłano propozycję rozmowy wideo…');
    requestTimer = setTimeout(() => {
      if (state !== 'requesting') return;
      system('Rozmówca nie odpowiedział na propozycję wideo.');
      hangup(true);
    }, REQUEST_TIMEOUT_MS);
  }

  async function accept() {
    removeInvite();
    try {
      await startLocalMedia();
    } catch (err) {
      mediaError(err);
      socket.emit('video:decline');
      return cleanup();
    }
    if (!canUse()) return cleanup();
    setState('connecting');
    createPeer(); // odbierający czeka na ofertę
    socket.emit('video:accept');
  }

  function decline() {
    removeInvite();
    socket.emit('video:decline');
    setState('idle');
  }

  function hangup(notifyPartner = true) {
    if (notifyPartner && state !== 'idle') socket.emit('video:end');
    cleanup();
  }

  function cleanup() {
    clearTimeout(requestTimer);
    removeInvite();
    pc?.close();
    pc = null;
    pendingCandidates = [];
    for (const track of localStream?.getTracks() ?? []) track.stop();
    localStream = null;
    ui.local.srcObject = null;
    ui.remote.srcObject = null;
    ui.stage.classList.remove('revealed');
    setState('idle');
  }

  function removeInvite() {
    inviteCard?.remove();
    inviteCard = null;
  }

  function syncToggles() {
    const mic = localStream?.getAudioTracks()[0];
    const cam = localStream?.getVideoTracks()[0];
    const micOn = mic?.enabled ?? false;
    const camOn = cam?.enabled ?? false;
    ui.mic.setAttribute('aria-pressed', String(micOn));
    ui.mic.setAttribute('aria-label', micOn ? 'Mikrofon włączony' : 'Mikrofon wyciszony');
    ui.mic.title = micOn ? 'Wycisz mikrofon' : 'Włącz mikrofon';
    ui.cam.setAttribute('aria-pressed', String(camOn));
    ui.cam.setAttribute('aria-label', camOn ? 'Kamera włączona' : 'Kamera wyłączona');
    ui.cam.title = camOn ? 'Wyłącz kamerę' : 'Włącz kamerę';
    ui.stage.toggleAttribute('data-cam-off', !camOn);
  }

  // ------------------------------------------------------------ gniazdo
  socket.on('video:request', () => {
    if (!canUse() || state !== 'idle') return;
    setState('incoming');
    inviteCard = card('📹 Nieznajomy proponuje rozmowę wideo', [
      ['Włącz kamerę i dołącz', 'btn-primary', accept],
      ['Nie, dzięki', 'btn-ghost', decline],
    ]);
  });

  socket.on('video:accept', async () => {
    if (state !== 'requesting' || !localStream) return;
    clearTimeout(requestTimer);
    setState('connecting');
    createPeer();
    try {
      await pc.setLocalDescription(await pc.createOffer());
      socket.emit('video:signal', { type: 'offer', sdp: pc.localDescription.sdp });
    } catch {
      toast('Nie udało się rozpocząć wideo.');
      hangup(true);
    }
  });

  socket.on('video:decline', () => {
    if (state !== 'requesting') return;
    system('Rozmówca nie chce teraz rozmowy wideo.');
    cleanup();
  });

  socket.on('video:end', () => {
    if (state === 'idle') return;
    if (state !== 'incoming') system('Wideo zostało zakończone.');
    cleanup();
  });

  socket.on('video:signal', async (signal) => {
    if (!pc) return; // sygnał bez zgody – ignorujemy
    try {
      if (signal.type === 'offer') {
        if (pc.signalingState !== 'stable') return;
        await pc.setRemoteDescription(signal);
        await flushCandidates();
        await pc.setLocalDescription(await pc.createAnswer());
        socket.emit('video:signal', { type: 'answer', sdp: pc.localDescription.sdp });
      } else if (signal.type === 'answer') {
        if (pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(signal);
        await flushCandidates();
      } else if (signal.type === 'candidate') {
        if (!signal.candidate) return;
        if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate);
        else pendingCandidates.push(signal.candidate);
      }
    } catch (err) {
      console.warn('Błąd sygnalizacji WebRTC', err);
    }
  });

  // ------------------------------------------------------------ DOM
  ui.btn.addEventListener('click', () => (state === 'idle' ? request() : hangup(true)));
  ui.hangup.addEventListener('click', () => {
    hangup(true);
    system('Zakończyłeś wideo.');
  });
  ui.reveal.addEventListener('click', () => ui.stage.classList.add('revealed'));
  ui.mic.addEventListener('click', () => {
    const t = localStream?.getAudioTracks()[0];
    if (t) t.enabled = !t.enabled;
    syncToggles();
  });
  ui.cam.addEventListener('click', () => {
    const t = localStream?.getVideoTracks()[0];
    if (t) t.enabled = !t.enabled;
    syncToggles();
  });
  window.addEventListener('pagehide', () => hangup(true));

  setState('idle');

  return {
    setIceServers: (servers) => (iceServers = Array.isArray(servers) ? servers : []),
    /** wywoływane przy zmianie pokoju – pokazuje/ukrywa przycisk */
    setAvailable(available) {
      ui.btn.hidden = !available;
      if (!available && state !== 'idle') hangup(false);
    },
    end: () => hangup(true),
    get active() {
      return state !== 'idle';
    },
  };
}
