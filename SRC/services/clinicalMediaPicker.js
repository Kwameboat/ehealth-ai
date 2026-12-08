/**
 * Shared clinical upload pickers — multi-select gallery/PDF, single camera photo.
 */
import * as ImagePicker from 'expo-image-picker';
import { pickPdfDocument } from './pickPdf';
import { guessImageMimeType } from './fileToBase64';
import { Platform } from 'react-native';
import { hasNativeCamera, openWebFilesInput, takeNativePhoto } from './webFilePicker';

const isWeb = Platform.OS === 'web' && typeof document !== 'undefined';

export const MAX_UPLOAD_FILES = 6;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

const GALLERY_OPTS = {
  mediaTypes: ImagePicker.MediaTypeOptions.Images,
  allowsMultipleSelection: true,
  allowsEditing: false,
  quality: 0.85,
};

const CAMERA_OPTS = {
  mediaTypes: ImagePicker.MediaTypeOptions.Images,
  allowsEditing: false,
  quality: 0.85,
};

function normalizeImageAsset(asset) {
  if (!asset?.uri) return null;
  return {
    uri: asset.uri,
    file: asset.file,
    name: asset.fileName || asset.name || 'photo.jpg',
    mimeType: asset.mimeType || guessImageMimeType(asset.uri, asset.fileName),
    size: asset.fileSize || asset.size,
    kind: 'image',
  };
}

function normalizePdfAsset(asset) {
  if (!asset?.uri && !asset?.file) return null;
  return {
    uri: asset.uri,
    file: asset.file,
    name: asset.name || 'document.pdf',
    mimeType: asset.mimeType || 'application/pdf',
    size: asset.size,
    kind: 'pdf',
  };
}

function trimAssets(assets, max = MAX_UPLOAD_FILES) {
  return assets.filter(Boolean).slice(0, max);
}

/** Photos are resized before sending, so only very large ones (and PDFs over 8 MB) are refused. */
const MAX_PHOTO_BYTES = 40 * 1024 * 1024;

function rejectOversized(assets) {
  const ok = [];
  for (const a of assets) {
    if (!a) continue;
    const limit = a.kind === 'image' ? MAX_PHOTO_BYTES : MAX_FILE_BYTES;
    if (a.size && a.size > limit) continue;
    ok.push(a);
  }
  return ok;
}

/** @returns {Promise<Array<{ uri, file?, name, mimeType, size?, kind: 'image' }>>} */
export async function pickClinicalGalleryImages() {
  if (isWeb) {
    // Keeps the File (no slow full-size data URL); photos are resized when sent.
    const files = await openWebFilesInput({ accept: 'image/*', multiple: true });
    return trimAssets(files.map(normalizeImageAsset));
  }
  await ImagePicker.requestMediaLibraryPermissionsAsync();
  const result = await ImagePicker.launchImageLibraryAsync(GALLERY_OPTS);
  if (result.canceled || !result.assets?.length) return [];
  const assets = trimAssets(
    rejectOversized(result.assets.map(normalizeImageAsset))
  );
  return assets;
}

/** @returns {Promise<{ uri, file?, name, mimeType, size?, kind: 'image' } | null>} */
export async function takeClinicalPhoto() {
  if (hasNativeCamera()) {
    // Android app: the app opens the camera itself and returns a resized, upright JPEG.
    return normalizeImageAsset(await takeNativePhoto());
  }
  if (isWeb) {
    const [file] = await openWebFilesInput({ accept: 'image/*', capture: 'environment', multiple: false });
    return file ? normalizeImageAsset(file) : null;
  }
  const { status } = await ImagePicker.requestCameraPermissionsAsync();
  if (status !== 'granted') return null;
  const result = await ImagePicker.launchCameraAsync(CAMERA_OPTS);
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = normalizeImageAsset(result.assets[0]);
  if (asset?.size && asset.size > MAX_PHOTO_BYTES) return null;
  return asset;
}

/** @returns {Promise<Array<{ uri, file?, name, mimeType, size?, kind: 'pdf' }>>} */
export async function pickClinicalPdfDocuments() {
  const result = await pickPdfDocument({ multiple: true });
  if (result.canceled || !result.assets?.length) return [];
  return trimAssets(rejectOversized(result.assets.map(normalizePdfAsset)));
}
