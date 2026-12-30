import * as ImagePicker from 'expo-image-picker';
import { uploadImage } from './api';

// Matches DocumentController::store validation (`max:10240` KB = 10 MB).
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const DOCUMENT_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

// Guarded require keeps older binaries (pre-document-picker OTAs) working with
// photo uploads instead of crashing at bundle load.
let DocumentPicker = null;
try {
  // eslint-disable-next-line global-require
  DocumentPicker = require('expo-document-picker');
} catch (_) {
  DocumentPicker = null;
}

/**
 * Let the user pick a photo and upload it. Resolves to:
 *   { url } on success · { canceled: true } · { error } (permission failure)
 *   · { error, uri } (upload failure — the picked local uri is retained so
 *     callers can show it and retry the upload without re-picking)
 */
export async function pickAndUploadImage({ aspect = [1, 1] } = {}) {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return { error: 'permission' };

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect,
    quality: 0.7,
  });
  if (result.canceled) return { canceled: true };

  const uri = result.assets[0].uri;
  try {
    const url = await uploadImage(uri);
    return { url };
  } catch (e) {
    return { error: e?.message || 'upload_failed', uri };
  }
}

/**
 * Pick a photo of a record WITHOUT uploading (the caller attaches a title /
 * category and posts it to the documents endpoint). Resolves to:
 *   { uri, name, mimeType?, size? } · { canceled: true } · { error }
 */
export async function pickRecordImage() {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return { error: 'permission' };

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 0.7,
  });
  if (result.canceled) return { canceled: true };

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    name: asset.fileName || (asset.uri.split('/').pop() || 'document.jpg'),
    mimeType: asset.mimeType,
    size: asset.fileSize,
  };
}

/**
 * Pick a PDF or image file from the system document picker WITHOUT uploading.
 * Guarded require keeps older binaries (pre-document-picker OTAs) working with
 * photos instead of crashing. Resolves to:
 *   { uri, name, mimeType, size?, file? } · { canceled: true }
 *   · { error: 'too_large', size, maxBytes }
 *   · { error: 'unavailable' | 'pick_failed' }
 */
export async function pickRecordDocument() {
  if (!DocumentPicker?.getDocumentAsync) return { error: 'unavailable' };

  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: DOCUMENT_MIME_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
      base64: false,
    });
    if (!result || result.canceled || !result.assets?.length) {
      return { canceled: true };
    }
    const asset = result.assets[0];
    if (typeof asset.size === 'number' && asset.size > MAX_DOCUMENT_BYTES) {
      return { error: 'too_large', size: asset.size, maxBytes: MAX_DOCUMENT_BYTES };
    }
    const name = asset.name || (asset.uri?.split('/').pop() || 'document.pdf');
    const mimeType = asset.mimeType || (/\.pdf$/i.test(name) ? 'application/pdf' : undefined);
    return {
      uri: asset.uri,
      name,
      mimeType,
      size: asset.size,
      file: asset.file,
    };
  } catch (_) {
    return { error: 'pick_failed' };
  }
}
