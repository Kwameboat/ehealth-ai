import { Alert, Platform } from 'react-native';

const MAX_BYTES = 8 * 1024 * 1024;
/** Photos are resized before they are sent (see imageShrink.js), so big camera photos are fine. */
const MAX_PHOTO_BYTES = 40 * 1024 * 1024;

function isPdfFile(file) {
  return file.type === 'application/pdf' || String(file.name || '').toLowerCase().endsWith('.pdf');
}

function tooBig(file) {
  return file.size > (isPdfFile(file) ? MAX_BYTES : MAX_PHOTO_BYTES);
}

/**
 * Open file input synchronously inside a user gesture (required on iOS Safari).
 */
export function openWebFileInput({ accept, capture }) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (capture) {
      input.setAttribute('capture', capture);
    }

    Object.assign(input.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '2px',
      height: '2px',
      opacity: '0.01',
      zIndex: '2147483647',
      fontSize: '16px',
    });

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        input.remove();
      } catch (_) {
        /* ignore */
      }
      resolve(value);
    };

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      if (tooBig(file)) {
        Alert.alert('File too large', isPdfFile(file) ? 'Please use a PDF under 8 MB.' : 'This photo is too large.');
        finish(null);
        return;
      }
      const isPdf =
        file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      finish({
        type: isPdf ? 'pdf' : 'image',
        name: file.name || (isPdf ? 'document.pdf' : 'photo.jpg'),
        uri: URL.createObjectURL(file),
        file,
        mimeType: file.type || (isPdf ? 'application/pdf' : 'image/jpeg'),
        size: file.size,
      });
    });

    document.body.appendChild(input);
    try {
      input.click();
    } catch (e) {
      finish(null);
      return;
    }

    window.setTimeout(() => finish(null), 120000);
  });
}

/**
 * Several files at once (photos and/or PDFs). Must be called directly inside
 * a tap/click handler. Resolves to an array (empty if cancelled).
 */
export function openWebFilesInput({ accept, capture, multiple = true, maxFiles = 6 }) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve([]);
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (multiple) input.multiple = true;
    if (capture) input.setAttribute('capture', capture);
    Object.assign(input.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '2px',
      height: '2px',
      opacity: '0.01',
      zIndex: '2147483647',
      fontSize: '16px',
    });

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      try {
        input.remove();
      } catch (_) {
        /* ignore */
      }
      resolve(value);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      const skipped = files.filter(tooBig);
      if (skipped.length) Alert.alert('File too large', 'Each PDF must be under 8 MB. Larger files were skipped.');
      const picked = files
        .filter((f) => !tooBig(f))
        .slice(0, maxFiles)
        .map((file) => {
          const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
          return {
            type: isPdf ? 'pdf' : 'image',
            name: file.name || (isPdf ? 'document.pdf' : 'photo.jpg'),
            uri: URL.createObjectURL(file),
            file,
            mimeType: file.type || (isPdf ? 'application/pdf' : 'image/jpeg'),
            size: file.size,
          };
        });
      finish(picked);
    });
    // 'cancel' fires in modern browsers; the focus fallback covers older ones.
    input.addEventListener('cancel', () => finish([]));
    const onFocus = () => window.setTimeout(() => {
      if (!input.files?.length) finish([]);
    }, 1500);

    document.body.appendChild(input);
    try {
      input.click();
      window.addEventListener('focus', onFocus);
    } catch (e) {
      finish([]);
    }
  });
}

/**
 * Mobile web: menu so each option runs input.click() in its own tap handler.
 */
export function pickWebAttachmentMenu() {
  return new Promise((resolve) => {
    Alert.alert('Attach file', 'Choose photo or PDF', [
      {
        text: 'Photo library',
        onPress: () => {
          openWebFileInput({ accept: 'image/*' }).then(resolve);
        },
      },
      {
        text: 'Take photo',
        onPress: () => {
          openWebFileInput({ accept: 'image/*', capture: 'environment' }).then(resolve);
        },
      },
      {
        text: 'PDF document',
        onPress: () => {
          openWebFileInput({ accept: 'application/pdf,.pdf' }).then(resolve);
        },
      },
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
    ]);
  });
}

// ---------- Android app camera (EhNative.takePhoto, app 1.4.0+) ----------

let nextPhotoId = 1;
const waiting = new Map();

function nativeBridge() {
  return typeof window !== 'undefined' && window.EhNative && typeof window.EhNative.takePhoto === 'function'
    ? window.EhNative
    : null;
}

export function hasNativeCamera() {
  return Platform.OS === 'web' && !!nativeBridge();
}

function dataUrlAsset(dataUrl) {
  const b64 = dataUrl.split(',')[1] || '';
  return {
    uri: dataUrl,
    name: `photo-${Date.now()}.jpg`,
    mimeType: 'image/jpeg',
    size: Math.floor((b64.length * 3) / 4),
  };
}

if (typeof window !== 'undefined') {
  window.__ehPhoto = (id, dataUrl, error) => {
    const w = waiting.get(id);
    if (dataUrl) {
      try {
        window.EhNative?.photoReceived?.(id);
      } catch {
        /* ignore */
      }
    }
    if (!w) return;
    waiting.delete(id);
    if (error && !dataUrl) w.reject(new Error(error));
    else w.resolve(dataUrl ? dataUrlAsset(dataUrl) : null);
  };
}

/** Opens the phone camera through the Android app. Resolves null when cancelled. */
export function takeNativePhoto() {
  const bridge = nativeBridge();
  if (!bridge) return Promise.resolve(null);
  const id = nextPhotoId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    try {
      bridge.takePhoto(id);
    } catch (e) {
      waiting.delete(id);
      reject(e);
    }
  });
}

/**
 * A photo taken while Android closed the app in the background (low memory): the app was
 * restarted, so nobody was waiting for it. Returns it once, or null.
 */
export function takePendingNativePhoto() {
  try {
    const raw = typeof window !== 'undefined' && window.EhNative?.takePendingPhoto?.();
    if (!raw) return null;
    const nl = raw.indexOf('\n');
    const id = Number(raw.slice(0, nl));
    const dataUrl = raw.slice(nl + 1);
    if (!dataUrl.startsWith('data:image/')) return null;
    window.EhNative?.photoReceived?.(id);
    return dataUrlAsset(dataUrl);
  } catch {
    return null;
  }
}
