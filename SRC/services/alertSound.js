/**
 * eHealth AI alert sounds (web, installed web app and the Android app's built-in browser view).
 *  - chime(): one short eHealth chime, for ordinary notifications and reminders.
 *  - startRing(ms): the eHealth ring, looping until stopRing() or `ms` has passed, for new
 *    home-visit assignments.
 * Browsers only play sound after the person has touched the page once; unlockAudio() is called on
 * the first touch so later alerts can sound. The phone also vibrates where it can.
 */
import { Platform } from 'react-native';

const isWeb = Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.Audio !== 'undefined';

let chimeEl = null;
let ringEl = null;
let ringTimer = null;
let vibeTimer = null;
let unlocked = false;

function el(kind) {
  if (!isWeb) return null;
  if (kind === 'ring') {
    if (!ringEl) {
      ringEl = new window.Audio('/sounds/eh-ring.mp3');
      ringEl.loop = true;
      ringEl.preload = 'auto';
    }
    return ringEl;
  }
  if (!chimeEl) {
    chimeEl = new window.Audio('/sounds/eh-chime.mp3');
    chimeEl.preload = 'auto';
  }
  return chimeEl;
}

function vibrate(pattern) {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    /* ignore */
  }
}

/** Call once on the first touch/click so sounds may play later. */
export function unlockAudio() {
  if (!isWeb || unlocked) return;
  unlocked = true;
  for (const a of [el('chime'), el('ring')]) {
    try {
      a.muted = true;
      const p = a.play();
      const reset = () => {
        a.pause();
        a.currentTime = 0;
        a.muted = false;
      };
      if (p && p.then) p.then(reset, () => (a.muted = false));
      else reset();
    } catch {
      a.muted = false;
    }
  }
}

export function installAudioUnlock() {
  if (!isWeb || typeof document === 'undefined') return;
  const once = () => {
    unlockAudio();
    document.removeEventListener('pointerdown', once, true);
    document.removeEventListener('keydown', once, true);
    document.removeEventListener('touchstart', once, true);
  };
  document.addEventListener('pointerdown', once, true);
  document.addEventListener('keydown', once, true);
  document.addEventListener('touchstart', once, true);
}

/** One eHealth chime. Resolves to false if the browser blocked the sound. */
export async function chime() {
  vibrate([180, 90, 180]);
  const a = el('chime');
  if (!a || ringTimer) return false; // the ring is already sounding
  try {
    a.currentTime = 0;
    await a.play();
    return true;
  } catch {
    return false;
  }
}

/** Ring (looping) for up to `ms` milliseconds. Resolves to false if the browser blocked the sound. */
export async function startRing(ms = 60000) {
  stopRing();
  const a = el('ring');
  ringTimer = setTimeout(stopRing, Math.max(1000, ms));
  vibrate([700, 400, 700, 400, 700]);
  vibeTimer = setInterval(() => vibrate([700, 400, 700, 400, 700]), 3000);
  if (!a) return false;
  try {
    a.currentTime = 0;
    await a.play();
    return true;
  } catch {
    return false;
  }
}

export function stopRing() {
  if (ringTimer) clearTimeout(ringTimer);
  if (vibeTimer) clearInterval(vibeTimer);
  ringTimer = null;
  vibeTimer = null;
  vibrate(0);
  if (ringEl) {
    try {
      ringEl.pause();
      ringEl.currentTime = 0;
    } catch {
      /* ignore */
    }
  }
}

export function isRinging() {
  return !!ringTimer;
}
