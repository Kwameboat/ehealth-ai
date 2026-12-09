/*
 * eHealth AI in-app video consultation (WebRTC).
 *
 * The doctor always makes the WebRTC offer and the patient answers, so the two sides never
 * offer at the same time. The server (/ws/call) only relays messages between them.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'ehealth_call_token';
  const VIDEO_MAX_BITRATE = 600000; // keeps mobile data use moderate (~4.5 MB a minute at most)

  // ---- token (kept out of the address bar and history) --------------------------------
  let token = '';
  {
    const m = /(?:^|[#&])t=([^&]+)/.exec(location.hash || '');
    if (m) {
      token = decodeURIComponent(m[1]);
      try { sessionStorage.setItem(TOKEN_KEY, token); } catch (_) {}
      history.replaceState(null, '', location.pathname);
    } else {
      try { token = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (_) {}
    }
  }
  function tokenRole() {
    try {
      const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return p.role;
    } catch (_) {
      return null;
    }
  }

  // ---- state --------------------------------------------------------------------------
  const state = {
    role: tokenRole(),
    ws: null,
    pc: null,
    iceServers: [],
    localStream: null,
    remoteStream: null,
    micOn: true,
    camOn: true,
    facing: 'user',
    joined: false,
    leaving: false,
    peerPresent: false,
    pendingCandidates: [],
    reconnectTries: 0,
    connectedAt: 0,
    timerId: null,
    disconnectTimer: null,
    wakeLock: null,
  };

  // ---- small UI helpers ---------------------------------------------------------------
  function show(id) {
    for (const s of ['lobby', 'call', 'done']) $(s).classList.toggle('hidden', s !== id);
  }
  function setStatus(text) {
    $('status-text').textContent = text;
  }
  function banner(text) {
    $('banner').textContent = text || '';
    $('banner').classList.toggle('hidden', !text);
  }
  function initials(name) {
    const parts = String(name || '').replace(/^dr\.?\s+/i, '').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }
  function goBack() {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (_) {}
    location.replace('/');
  }
  function finish(title, sub, { canRejoin = false } = {}) {
    state.leaving = true;
    stopTimer();
    closePeer();
    if (state.ws) {
      try { state.ws.close(1000); } catch (_) {}
      state.ws = null;
    }
    stopLocal();
    releaseWakeLock();
    $('done-title').textContent = title;
    $('done-sub').textContent = sub || '';
    $('done-rejoin').classList.toggle('hidden', !canRejoin);
    show('done');
  }

  // ---- camera & microphone ------------------------------------------------------------
  async function getMedia() {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const video = { facingMode: state.facing, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('This browser cannot make video calls. Open eHealth AI in Chrome, or update the eHealth AI app.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video });
    } catch (err) {
      // No camera, or camera refused: carry on with voice only.
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        s.__noCamera = true;
        return s;
      } catch (err2) {
        const denied = /NotAllowed|Permission|Security/i.test(String(err2 && (err2.name || err2.message)));
        throw new Error(
          denied
            ? 'Microphone access was blocked. Allow the camera and microphone for eHealth AI in your phone or browser settings, then tap Try again.'
            : 'No microphone was found. Connect one, or use another device, then tap Try again.'
        );
      }
    }
  }

  function stopLocal() {
    if (state.localStream) state.localStream.getTracks().forEach((t) => t.stop());
    state.localStream = null;
  }

  function applyLocalToggles() {
    const s = state.localStream;
    if (!s) return;
    s.getAudioTracks().forEach((t) => { t.enabled = state.micOn; });
    s.getVideoTracks().forEach((t) => { t.enabled = state.camOn; });
    const hasVideo = s.getVideoTracks().length > 0;

    $('lobby-mic').textContent = state.micOn ? '🎙 Mic on' : '🔇 Mic off';
    $('lobby-mic').classList.toggle('off', !state.micOn);
    $('lobby-cam').textContent = !hasVideo ? '📷 No camera' : state.camOn ? '📷 Camera on' : '📷 Camera off';
    $('lobby-cam').classList.toggle('off', !state.camOn || !hasVideo);
    $('lobby-cam').disabled = !hasVideo;
    $('preview-off').classList.toggle('hidden', hasVideo && state.camOn);

    $('btn-mic').classList.toggle('off', !state.micOn);
    $('btn-mic').querySelector('span').textContent = state.micOn ? 'Mute' : 'Unmute';
    $('btn-cam').classList.toggle('off', !state.camOn || !hasVideo);
    $('btn-cam').disabled = !hasVideo;
    $('btn-flip').classList.toggle('hidden', !hasVideo);
    $('local-wrap').classList.toggle('cam-off', !state.camOn || !hasVideo);
    $('local-wrap').classList.toggle('mirror', state.facing === 'user');
    sendMsg({ type: 'media', data: { audio: state.micOn, video: state.camOn && hasVideo } });
  }

  async function prepareLobby() {
    $('lobby-title').textContent = state.role === 'doctor' ? 'Start the video consultation' : 'Join your video consultation';
    $('lobby-sub').textContent = 'Check your camera and microphone, then join.';
    $('lobby-error').classList.add('hidden');
    $('join-btn').disabled = true;
    $('join-btn').textContent = 'Join call';
    if (!token) {
      finish('This call link is not valid', 'Go back to eHealth AI and tap Join video call on your booking.');
      return;
    }
    try {
      state.localStream = await getMedia();
      $('preview').srcObject = state.localStream;
      $('local').srcObject = state.localStream;
      if (state.localStream.__noCamera) {
        state.camOn = false;
        $('lobby-sub').textContent = "We couldn't use your camera, so this will be a voice call. Your doctor will still hear you.";
      }
      applyLocalToggles();
      $('join-btn').disabled = false;
    } catch (err) {
      $('lobby-error').textContent = err.message;
      $('lobby-error').classList.remove('hidden');
      $('join-btn').disabled = false;
      $('join-btn').textContent = 'Try again';
    }
  }

  async function flipCamera() {
    const s = state.localStream;
    if (!s || !s.getVideoTracks().length) return;
    const next = state.facing === 'user' ? 'environment' : 'user';
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: next }, width: { ideal: 640 }, height: { ideal: 480 } } });
      const newTrack = fresh.getVideoTracks()[0];
      const old = s.getVideoTracks()[0];
      newTrack.enabled = state.camOn;
      if (state.pc) {
        const sender = state.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
        if (sender) await sender.replaceTrack(newTrack);
      }
      s.removeTrack(old);
      old.stop();
      s.addTrack(newTrack);
      state.facing = next;
      $('local').srcObject = s;
      applyLocalToggles();
    } catch (_) {
      banner('This device has only one camera');
      setTimeout(() => banner(''), 2500);
    }
  }

  // ---- wake lock: keep the screen on during the call ---------------------------------
  async function holdWakeLock() {
    try {
      if ('wakeLock' in navigator) state.wakeLock = await navigator.wakeLock.request('screen');
    } catch (_) {}
  }
  function releaseWakeLock() {
    try { state.wakeLock && state.wakeLock.release(); } catch (_) {}
    state.wakeLock = null;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.joined && !state.leaving) holdWakeLock();
  });

  // ---- signalling ---------------------------------------------------------------------
  function sendMsg(msg) {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg));
  }

  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/call`);
    state.ws = ws;
    ws.onopen = () => {
      state.reconnectTries = 0;
      ws.send(JSON.stringify({ type: 'join', token }));
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      onMessage(msg).catch((err) => console.error('[call]', err));
    };
    ws.onclose = (ev) => {
      if (state.ws !== ws || state.leaving) return;
      state.ws = null;
      if (ev.code >= 4000 && ev.code <= 4003) return; // handled by the error/replaced message
      // Network blip: try again, the call media may still be flowing meanwhile.
      state.reconnectTries += 1;
      if (state.reconnectTries > 8) {
        finish('Connection lost', 'Check your internet connection and rejoin the call.', { canRejoin: true });
        return;
      }
      banner('Reconnecting…');
      setTimeout(() => { if (!state.leaving) connect(); }, Math.min(1000 * state.reconnectTries, 5000));
    };
  }

  async function onMessage(msg) {
    switch (msg.type) {
      case 'joined': {
        state.joined = true;
        state.role = msg.role;
        state.iceServers = msg.iceServers || [];
        state.peerName = msg.peerName;
        banner('');
        $('peer-name').textContent = msg.peerName || '';
        $('peer-initials').textContent = initials(msg.peerName);
        if (msg.role === 'doctor' && msg.consultation && msg.consultation.chiefComplaint) {
          $('complaint-text').textContent = msg.consultation.chiefComplaint;
          $('complaint-box').classList.remove('hidden');
        }
        $('btn-hangup').querySelector('span').textContent = msg.role === 'doctor' ? 'End' : 'Leave';
        show('call');
        holdWakeLock();
        state.peerPresent = !!msg.peerPresent;
        if (msg.peerPresent) {
          setStatus(`Connecting to ${msg.peerName}…`);
          if (state.role === 'doctor') await startOffer();
        } else {
          setStatus(
            state.role === 'doctor'
              ? `Waiting for ${msg.peerName} to join. We've sent them a notification.`
              : `Waiting for ${msg.peerName} to join. Please stay on this screen.`
          );
        }
        applyLocalToggles();
        break;
      }
      case 'peer-joined':
        state.peerPresent = true;
        state.peerName = msg.name || state.peerName;
        banner('');
        setStatus(`Connecting to ${state.peerName}…`);
        closePeer();
        if (state.role === 'doctor') await startOffer();
        break;
      case 'peer-left':
        state.peerPresent = false;
        closePeer();
        stopTimer();
        showRemote(false);
        setStatus(`${state.peerName} left the call. Waiting for them to come back…`);
        break;
      case 'ended':
        finish('Consultation ended', `${state.peerName || 'The doctor'} ended the consultation. Thank you for using eHealth AI.`);
        break;
      case 'replaced':
        finish('Call moved', msg.message || 'You joined this call on another screen.');
        break;
      case 'error':
        finish("Can't join this call", msg.message || 'Please go back and try again.');
        break;
      case 'signal':
        await onSignal(msg.data || {});
        break;
      case 'media': {
        const d = msg.data || {};
        const flags = [];
        if (d.audio === false) flags.push('🔇 muted');
        if (d.video === false) flags.push('camera off');
        $('peer-flags').textContent = flags.length ? `· ${flags.join(' · ')}` : '';
        state.peerVideo = d.video !== false;
        updateRemoteVisibility();
        break;
      }
      default:
        break;
    }
  }

  // ---- peer connection ----------------------------------------------------------------
  function newPeer() {
    closePeer();
    const pc = new RTCPeerConnection({ iceServers: state.iceServers, bundlePolicy: 'max-bundle' });
    state.pc = pc;
    state.pendingCandidates = [];
    state.remoteStream = new MediaStream();
    $('remote').srcObject = state.remoteStream;

    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => pc.addTrack(t, state.localStream));
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) sendMsg({ type: 'signal', data: { candidate: e.candidate } });
    };
    pc.ontrack = (e) => {
      if (!state.remoteStream.getTracks().includes(e.track)) state.remoteStream.addTrack(e.track);
      playRemote();
      updateRemoteVisibility();
    };
    pc.onconnectionstatechange = () => {
      if (state.pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(state.disconnectTimer);
        banner('');
        startTimer();
        limitBitrate(pc);
        updateRemoteVisibility();
        applyLocalToggles();
      } else if (s === 'disconnected') {
        banner('Weak connection, trying to keep the call going…');
        clearTimeout(state.disconnectTimer);
        state.disconnectTimer = setTimeout(() => { if (state.pc === pc && pc.connectionState !== 'connected') restartIce(); }, 4000);
      } else if (s === 'failed') {
        restartIce();
      }
    };
    return pc;
  }

  function closePeer() {
    clearTimeout(state.disconnectTimer);
    if (state.pc) {
      state.pc.onicecandidate = state.pc.ontrack = state.pc.onconnectionstatechange = null;
      try { state.pc.close(); } catch (_) {}
    }
    state.pc = null;
    state.restarts = 0;
  }

  async function startOffer({ iceRestart = false } = {}) {
    const pc = iceRestart && state.pc ? state.pc : newPeer();
    const offer = await pc.createOffer({ iceRestart, offerToReceiveAudio: true, offerToReceiveVideo: true });
    await pc.setLocalDescription(offer);
    sendMsg({ type: 'signal', data: { description: pc.localDescription } });
  }

  async function restartIce() {
    if (!state.peerPresent || state.leaving) return;
    state.restarts = (state.restarts || 0) + 1;
    if (state.restarts > 3) {
      banner("Can't reach the other person. Check your internet, or leave and rejoin.");
      return;
    }
    banner('Reconnecting the video…');
    // Only the doctor offers; the patient's side follows the doctor's new offer.
    if (state.role === 'doctor') await startOffer({ iceRestart: true });
  }

  async function onSignal(data) {
    if (data.description) {
      const desc = data.description;
      if (desc.type === 'offer') {
        // Patient side: a fresh offer from the doctor (first call, rejoin, or ICE restart).
        let pc = state.pc;
        if (!pc || pc.signalingState !== 'stable' || pc.connectionState === 'failed' || pc.connectionState === 'closed') pc = newPeer();
        try {
          await pc.setRemoteDescription(desc);
        } catch (_) {
          // The doctor started a brand-new connection: start ours again too.
          pc = newPeer();
          await pc.setRemoteDescription(desc);
        }
        await flushCandidates(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendMsg({ type: 'signal', data: { description: pc.localDescription } });
      } else if (desc.type === 'answer' && state.pc && state.pc.signalingState === 'have-local-offer') {
        await state.pc.setRemoteDescription(desc);
        await flushCandidates(state.pc);
      }
    } else if (data.candidate) {
      const pc = state.pc;
      if (!pc || !pc.remoteDescription) {
        state.pendingCandidates.push(data.candidate);
        return;
      }
      try { await pc.addIceCandidate(data.candidate); } catch (_) {}
    }
  }

  async function flushCandidates(pc) {
    const list = state.pendingCandidates.splice(0);
    for (const c of list) {
      try { await pc.addIceCandidate(c); } catch (_) {}
    }
  }

  async function limitBitrate(pc) {
    for (const sender of pc.getSenders()) {
      if (!sender.track || sender.track.kind !== 'video' || !sender.getParameters) continue;
      try {
        const p = sender.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = VIDEO_MAX_BITRATE;
        await sender.setParameters(p);
      } catch (_) {}
    }
  }

  // ---- remote video -------------------------------------------------------------------
  function showRemote(on) {
    $('remote-off').classList.toggle('hidden', on);
  }
  function updateRemoteVisibility() {
    const s = state.remoteStream;
    const hasLiveVideo = !!(s && s.getVideoTracks().some((t) => t.readyState === 'live'));
    const connected = state.pc && state.pc.connectionState === 'connected';
    const on = !!(connected && hasLiveVideo && state.peerVideo !== false);
    if (connected && !on) setStatus(`${state.peerName}'s camera is off`);
    showRemote(on);
  }
  function playRemote() {
    const v = $('remote');
    const p = v.play();
    if (p && p.catch) {
      p.then(() => $('tap-to-play').classList.add('hidden')).catch(() => $('tap-to-play').classList.remove('hidden'));
    }
  }

  // ---- timer --------------------------------------------------------------------------
  function startTimer() {
    if (state.timerId) return;
    state.connectedAt = state.connectedAt || Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - state.connectedAt) / 1000);
      $('call-timer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    tick();
    state.timerId = setInterval(tick, 1000);
  }
  function stopTimer() {
    clearInterval(state.timerId);
    state.timerId = null;
  }

  // ---- buttons ------------------------------------------------------------------------
  $('lobby-mic').onclick = () => { state.micOn = !state.micOn; applyLocalToggles(); };
  $('lobby-cam').onclick = () => { state.camOn = !state.camOn; applyLocalToggles(); };
  $('btn-mic').onclick = () => { state.micOn = !state.micOn; applyLocalToggles(); };
  $('btn-cam').onclick = () => { state.camOn = !state.camOn; applyLocalToggles(); };
  $('btn-flip').onclick = flipCamera;
  $('tap-to-play').onclick = playRemote;
  $('lobby-back').onclick = goBack;
  $('done-back').onclick = goBack;
  $('done-rejoin').onclick = () => {
    state.leaving = false;
    state.joined = false;
    show('lobby');
    prepareLobby();
  };

  $('join-btn').onclick = async () => {
    if (!state.localStream) {
      await prepareLobby();
      return;
    }
    $('join-btn').disabled = true;
    $('join-btn').textContent = 'Joining…';
    // Unlock audio playback while we still have the tap.
    $('remote').play().catch(() => {});
    state.leaving = false;
    connect();
  };

  $('btn-hangup').onclick = () => {
    if (state.role === 'doctor') {
      $('end-sheet').classList.remove('hidden');
      return;
    }
    sendMsg({ type: 'leave' });
    finish('You left the call', 'You can rejoin from My bookings while the appointment time is open.', { canRejoin: true });
  };
  $('end-cancel').onclick = () => $('end-sheet').classList.add('hidden');
  $('end-leave').onclick = () => {
    $('end-sheet').classList.add('hidden');
    sendMsg({ type: 'leave' });
    finish('You left the call', 'The appointment is still open. Rejoin from your dashboard when ready.', { canRejoin: true });
  };
  $('end-complete').onclick = () => {
    $('end-sheet').classList.add('hidden');
    sendMsg({ type: 'end' });
    // Give the server a moment to record the end before the socket closes.
    setTimeout(() => finish('Consultation completed', 'The appointment is marked completed.'), 400);
  };

  window.addEventListener('pagehide', () => {
    if (!state.leaving) sendMsg({ type: 'leave' });
  });

  prepareLobby();
})();
