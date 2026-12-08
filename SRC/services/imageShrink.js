/**
 * Shrink photos in the browser (web / Android app WebView).
 * Phone camera photos are often 4000px+ and 5-12 MB; the assistant only needs ~1600px,
 * and the chat history only needs a small preview.
 */
import { Platform } from 'react-native';

const isWeb = Platform.OS === 'web' && typeof document !== 'undefined';

async function toBlob(src) {
  if (typeof Blob !== 'undefined' && src instanceof Blob) return src;
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Could not read image (${res.status})`);
  return res.blob();
}

async function decode(blob) {
  // createImageBitmap applies the photo's rotation (EXIF) so portrait shots stay upright.
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      /* fall back to <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('This image format cannot be opened here'));
      img.src = url;
    });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/**
 * @param {string|Blob} src data:/blob:/http URL or a Blob/File
 * @returns {Promise<{ dataUrl: string, base64: string, width: number, height: number } | null>}
 *   null when not on web or the image cannot be decoded (e.g. HEIC on some browsers).
 */
export async function shrinkImage(src, { maxDim = 1600, quality = 0.85 } = {}) {
  if (!isWeb || !src) return null;
  try {
    const blob = await toBlob(src);
    const img = await decode(blob);
    const w0 = img.width || img.naturalWidth;
    const h0 = img.height || img.naturalHeight;
    if (!w0 || !h0) return null;
    const scale = Math.min(1, maxDim / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs become white, not black, as JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    if (typeof img.close === 'function') img.close();
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (!dataUrl.startsWith('data:image/jpeg')) return null;
    return { dataUrl, base64: dataUrl.split(',')[1], width: w, height: h };
  } catch {
    return null;
  }
}

/** Small preview kept in the saved chat history (a few dozen KB). */
export async function makeThumbnail(src) {
  const out = await shrinkImage(src, { maxDim: 480, quality: 0.7 });
  return out?.dataUrl || null;
}
