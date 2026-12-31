import { Platform } from 'react-native';
import { File as FileSystemFile } from 'expo-file-system';
import { API_URL } from '../config';
import i18n, { currentLocale } from '../i18n';
import {
  getTokens, storeTokens, clearTokens, storePendingLogout, getPendingLogout, clearPendingLogout,
  getDeviceToken, storeDeviceToken, clearDeviceToken,
} from './tokenStorage';

// Re-exported so callers keep one import surface for auth plumbing.
export {
  getTokens, storeTokens, clearTokens, storePendingLogout, getPendingLogout, clearPendingLogout,
  getDeviceToken, storeDeviceToken, clearDeviceToken,
};

// ── Transport ────────────────────────────────────────────────────────────────

/**
 * Sent on every API call (JSON, uploads, export, token refresh) so the server
 * answers — errors, emails, pushes — in the language the app is showing.
 */
export const languageHeaders = () => ({ 'Accept-Language': currentLocale() });

/** Localtunnel reminder bypass is only ever sent in dev builds. */
export const devHeaders = () =>
  typeof __DEV__ !== 'undefined' && __DEV__ ? { 'bypass-tunnel-reminder': 'true' } : {};

// Device-recognition token (OWASP device-cookie pattern, #195): sent ONLY to
// auth endpoints so a recognized phone keeps its own login / reset / refresh
// budgets across IP changes and behind carrier NAT, never on regular API calls.
const DEVICE_TOKEN_PATHS = new Set([
  '/auth/login',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/refresh',
  '/auth/signup',
  '/auth/google',
  '/auth/apple',
]);

function needsDeviceToken(path) {
  if (typeof path !== 'string') return false;
  const clean = path.split(/[?#]/)[0];
  return DEVICE_TOKEN_PATHS.has(clean);
}

async function deviceTokenHeaders() {
  const token = await getDeviceToken().catch(() => null);
  return token ? { 'X-Device-Token': token } : {};
}

export const DEFAULT_TIMEOUT_MS = 15000;
// Multipart uploads can reach 10 MB (medical scans); allow 3 min for slow 3G/LTE.
export const UPLOAD_TIMEOUT_MS = 180000;
// Synchronous AI document extraction can take up to 90 s on the server;
// keep the client ceiling comfortably above that so reads aren't aborted
// mid-flight (leaving the document locked 'pending' for 5 min).
export const EXTRACTION_TIMEOUT_MS = 120000;
// Web PDF/CSV exports generate on the server before response headers arrive.
export const EXPORT_TIMEOUT_MS = 120000;

/**
 * A transport failure (offline, DNS, TLS) as an Error tagged isNetworkError,
 * so callers and the crash-report filter (scrub.js) can tell "no connection"
 * from a bug. The URL (record ids, signed links) is only included in dev.
 */
export function networkError(cause, url) {
  if (__DEV__) console.log('[API ERROR]', cause?.message, 'URL was:', url);
  const reason = cause?.message || i18n.t('common.errors.networkUnknown');
  const err = new Error(`${i18n.t('common.errors.network', { cause: reason })}${__DEV__ && url ? ` (${url})` : ''}`);
  err.isNetworkError = true;
  return err;
}

/** fetch() whose transport failures (and timeouts) are tagged via networkError(). */
export async function netFetch(url, init = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = typeof AbortController !== 'undefined' && timeoutMs > 0 ? new AbortController() : null;
  let timedOut = false;
  let timer = null;
  let onExternalAbort = null;

  if (controller) {
    if (init?.signal) {
      if (init.signal.aborted) {
        controller.abort(init.signal.reason);
      } else {
        onExternalAbort = () => controller.abort(init.signal.reason);
        init.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    const fetchInit = controller ? { ...init, signal: controller.signal } : init;
    return await fetch(url, fetchInit);
  } catch (e) {
    if (timedOut || e?.name === 'AbortError') {
      const reason = timedOut
        ? i18n.t('common.errors.timeout')
        : e?.message || i18n.t('common.errors.timeout');
      throw networkError(new Error(reason), url);
    }
    throw networkError(e, url);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (onExternalAbort && init?.signal) {
      init.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ── Token refresh (deduplicated so parallel 401s only refresh once) ───────────

// Only these mean the refresh token itself was rejected (invalid, expired,
// revoked, account disabled). Offline and 5xx failures keep the session —
// logging someone out because the network blipped wiped valid sessions.
const SESSION_ENDED = new Set([401, 403, 422]);

let _refreshPromise = null;

// Exported for authed raw fetches outside request() (uploads, export download)
// so every caller shares the same deduplicated refresh.
export async function refreshAccessToken() {
  if (_refreshPromise) return _refreshPromise;

  _refreshPromise = (async () => {
    const { refresh } = await getTokens();
    if (!refresh) throw new Error('SESSION_EXPIRED');

    // No client timeout on token refresh: aborting after the server rotates the
    // refresh token would leave the app holding the invalidated token and log
    // the user out on the next 401.
    const deviceHeaders = await deviceTokenHeaders();
    const res = await netFetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...devHeaders(),
        ...languageHeaders(),
        ...deviceHeaders,
      },
      body: JSON.stringify({ refresh_token: refresh }),
    }, { timeoutMs: 0 });

    if (SESSION_ENDED.has(res.status)) {
      await clearTokens();
      throw new Error('SESSION_EXPIRED');
    }
    if (!res.ok) {
      const err = new Error(i18n.t('common.errors.refreshFailed', { status: res.status }));
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    await storeTokens(data.access_token, data.refresh_token);
    if (data.device_token) {
      await storeDeviceToken(data.device_token).catch(() => {});
    }
    return data.access_token;
  })();

  try {
    return await _refreshPromise;
  } finally {
    _refreshPromise = null;
  }
}

// ── Core request ──────────────────────────────────────────────────────────────

export async function request(method, path, body, { skipAuth = false, timeoutMs } = {}) {
  const { access } = await getTokens();
  const deviceHeaders = needsDeviceToken(path) ? await deviceTokenHeaders() : {};

  const headers = {
    'Content-Type': 'application/json',
    ...devHeaders(),
    ...languageHeaders(),
    ...deviceHeaders,
  };
  if (!skipAuth && access) headers['Authorization'] = `Bearer ${access}`;

  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);

  // Default to 15 s on idempotent GETs only; non-idempotent writes wait unless
  // a caller sets timeoutMs explicitly so slow commits aren't aborted into
  // duplicate retries.
  const effectiveTimeout = timeoutMs ?? (method === 'GET' ? DEFAULT_TIMEOUT_MS : 0);
  const url = `${API_URL}${path}`;
  // Request logs are dev-only: release builds would write record ids and
  // signed URLs to the device log.
  if (__DEV__) console.log('[API]', method, url);
  let res = await netFetch(url, init, { timeoutMs: effectiveTimeout });
  if (__DEV__) console.log('[API]', res.status, url);

  // Auto-refresh on 401. A rejected refresh throws SESSION_EXPIRED; offline or
  // server errors propagate as-is so the session survives them.
  if (res.status === 401 && !skipAuth) {
    const newToken = await refreshAccessToken();
    res = await netFetch(url, {
      ...init,
      headers: { ...headers, Authorization: `Bearer ${newToken}` },
    }, { timeoutMs: effectiveTimeout });
  }

  if (res.status === 204) return null;

  const data = await res.json().catch(() => null);

  if (!res.ok) {
    const msg = data?.detail || i18n.t('common.errors.requestFailed', { status: res.status });
    const err = new Error(Array.isArray(msg) ? msg[0]?.msg ?? i18n.t('common.errors.validation') : msg);
    err.status = res.status;
    if (data?.code) err.code = data.code;
    if (data?.feature) err.feature = data.feature; // 402 upgrade_required
    throw err;
  }

  return data;
}

// ── Convenience wrappers ──────────────────────────────────────────────────────

export const get  = (path, opts) => request('GET',    path, undefined, opts);
export const post = (path, body, opts) => request('POST',   path, body, opts);
export const patch = (path, body, opts) => request('PATCH',  path, body, opts);
export const put  = (path, body, opts) => request('PUT',    path, body, opts);
export const del  = (path, opts) => request('DELETE', path, undefined, opts);

// ── Image upload (multipart) ──────────────────────────────────────────────────

// Expo SDK 57+/58's global fetch is the WinterCG implementation, whose multipart
// encoder only accepts web-standard Blob/File parts — it rejects React Native's
// classic { uri, name, type } descriptor with "Unsupported FormDataPart
// implementation", so every upload has to hand it a real Blob/File.
//   • Web: the picker returns a blob:/data: URI — fetch it into a File.
//   • Native: expo-file-system's File implements Blob (carrying bytes() + a
//     filename), which the encoder serializes correctly.
async function asFormFile(uri, name, type) {
  if (Platform.OS === 'web') {
    const blob = await (await fetch(uri)).blob();
    return new File([blob], name, { type: blob.type || type });
  }
  return new FileSystemFile(uri);
}

export async function uploadImage(localUri) {
  const name = (localUri.split('/').pop() || 'photo.jpg').split('?')[0];
  const ext = (/\.(\w+)$/.exec(name)?.[1] || 'jpg').toLowerCase();
  const type = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
  const filePart = await asFormFile(localUri, name, type);

  const send = (token) => {
    const form = new FormData();
    form.append('file', filePart);
    return netFetch(`${API_URL}/uploads`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...devHeaders(),
        ...languageHeaders(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form,
    }, { timeoutMs: UPLOAD_TIMEOUT_MS });
  };

  const { access } = await getTokens();
  let res = await send(access);

  // Share the request() refresh path: retry once with a fresh token on 401.
  if (res.status === 401) {
    res = await send(await refreshAccessToken());
  }

  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const err = new Error(data?.detail || i18n.t('common.errors.imageUploadFailed', { status: res.status }));
    err.status = res.status;
    if (data?.code) err.code = data.code;
    if (data?.feature) err.feature = data.feature;
    throw err;
  }
  const data = await res.json();
  return data.url; // relative /storage/... path, resolved client-side
}

// ── Document upload (multipart: file + metadata in one request) ───────────────

export async function uploadDocument(petId, file, fields = {}) {
  const rawName = (file.name || file.uri.split('/').pop() || 'document.jpg').split('?')[0];
  const explicitMime = typeof file.mimeType === 'string' && file.mimeType.trim()
    ? file.mimeType.trim().toLowerCase()
    : null;
  const ext = (/\.(\w+)$/.exec(rawName)?.[1] || '').toLowerCase();
  const type = explicitMime
    || (ext === 'pdf' ? 'application/pdf' : `image/${ext === 'jpg' || !ext ? 'jpeg' : ext}`);
  const name = type === 'application/pdf' && ext !== 'pdf' ? `${rawName}.pdf` : rawName;
  const filePart = Platform.OS === 'web' && file.file
    ? file.file
    : await asFormFile(file.uri, name, type);

  const send = (token) => {
    const form = new FormData();
    form.append('file', filePart);
    Object.entries(fields).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') form.append(k, String(v));
    });
    return netFetch(`${API_URL}/pets/${petId}/documents`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...devHeaders(),
        ...languageHeaders(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form,
    }, { timeoutMs: UPLOAD_TIMEOUT_MS });
  };

  const { access } = await getTokens();
  let res = await send(access);

  // Retry once with a fresh token on 401 (mirrors uploadImage).
  if (res.status === 401) {
    res = await send(await refreshAccessToken());
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.detail || i18n.t('common.errors.documentUploadFailed', { status: res.status }));
    err.status = res.status;
    if (data?.code) err.code = data.code;
    if (data?.feature) err.feature = data.feature;
    throw err;
  }
  return data; // the created document record
}

/**
 * A plan gate refused the request (402 upgrade_required): offer the paywall,
 * navigation.navigate('Paywall', { feature: err.feature }). Unused while every
 * gate is off on the server.
 */
export function isUpgradeRequired(err) {
  return err?.status === 402 && err?.code === 'upgrade_required';
}
