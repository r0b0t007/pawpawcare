// Error shapes the crash-report filter (services/scrub.js) relies on, and no
// request URLs (record ids, signed links) in release-build errors or logs.
jest.mock('../tokenStorage', () => ({
  getTokens: jest.fn(() => Promise.resolve({ access: 'a', refresh: 'r' })),
  storeTokens: jest.fn(() => Promise.resolve()),
  clearTokens: jest.fn(() => Promise.resolve()),
  getDeviceToken: jest.fn(() => Promise.resolve(null)),
  storeDeviceToken: jest.fn(() => Promise.resolve()),
  clearDeviceToken: jest.fn(() => Promise.resolve()),
}));
jest.mock('expo-file-system', () => ({ File: function File() {} }));

import { get, post, netFetch, uploadImage, uploadDocument, isUpgradeRequired, refreshAccessToken } from '../api';
import i18n from '../../i18n';
import { clearTokens, getDeviceToken, storeDeviceToken, clearDeviceToken } from '../tokenStorage';

const originalDev = global.__DEV__;
const originalFetch = global.fetch;
afterEach(() => {
  global.__DEV__ = originalDev;
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('network failures are flagged and carry no URL in release builds', async () => {
  global.__DEV__ = false;
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed')));

  const err = await get('/pets/9f1c2b7e-4a6d-4c1e-9b0a-3d2f1e0c9a8b/documents').catch((e) => e);

  expect(err.isNetworkError).toBe(true);
  expect(err.message).toBe('Network error: Network request failed');
  expect(log).not.toHaveBeenCalled();
});

test('API errors keep their status and the server error code', async () => {
  global.__DEV__ = false;
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: false,
      status: 402,
      json: () => Promise.resolve({ detail: 'Upgrade to use this feature', code: 'upgrade_required' }),
    }),
  );

  const err = await get('/pets').catch((e) => e);

  expect(err.message).toBe('Upgrade to use this feature');
  expect(err.status).toBe(402);
  expect(err.code).toBe('upgrade_required');
});

const json = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

describe('expired access token', () => {
  beforeEach(() => {
    global.__DEV__ = false;
    clearTokens.mockClear();
  });

  test('offline during the refresh keeps the session and reports a network error', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(json(401)) // access token expired
      .mockRejectedValueOnce(new TypeError('Network request failed')); // refresh call

    const err = await get('/pets').catch((e) => e);

    expect(err.isNetworkError).toBe(true);
    expect(err.message).not.toBe('SESSION_EXPIRED');
    expect(clearTokens).not.toHaveBeenCalled();
  });

  test('a server error during the refresh keeps the session', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(503));

    const err = await get('/pets').catch((e) => e);

    expect(err.status).toBe(503);
    expect(err.message).not.toBe('SESSION_EXPIRED');
    expect(clearTokens).not.toHaveBeenCalled();
  });

  test('a rejected refresh token ends the session', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(401, { detail: 'Invalid refresh token' }));

    const err = await get('/pets').catch((e) => e);

    expect(err.message).toBe('SESSION_EXPIRED');
    expect(clearTokens).toHaveBeenCalled();
  });

  test('offline on the retried request is still a network error', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(200, { access_token: 'a2', refresh_token: 'r2' }))
      .mockRejectedValueOnce(new TypeError('Network request failed'));

    const err = await get('/pets').catch((e) => e);

    expect(err.isNetworkError).toBe(true);
  });
});

test('uploads tag offline failures as network errors too', async () => {
  global.__DEV__ = false;
  global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed')));

  const err = await uploadImage('file:///tmp/photo.jpg').catch((e) => e);

  expect(err.isNetworkError).toBe(true);
  expect(err.message).toBe('Network error: Network request failed');
});

describe('Accept-Language', () => {
  afterEach(() => i18n.changeLanguage('en'));
  const lang = (call) => call[1].headers['Accept-Language'];

  test('every JSON request, the token refresh and the retry carry the app language', async () => {
    global.__DEV__ = false;
    global.fetch = jest.fn().mockResolvedValue(json(200, []));
    await get('/pets');
    expect(lang(global.fetch.mock.calls[0])).toBe('en');

    await i18n.changeLanguage('es');
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(200, { access_token: 'a2', refresh_token: 'r2' }))
      .mockResolvedValueOnce(json(200, []));
    await get('/pets');
    expect(global.fetch.mock.calls.map(lang)).toEqual(['es', 'es', 'es']);
  });

  test('uploads carry it too', async () => {
    global.__DEV__ = false;
    await i18n.changeLanguage('fr');
    global.fetch = jest.fn().mockResolvedValue(json(200, { url: '/storage/x.jpg', id: 'd1' }));
    await uploadImage('file:///tmp/photo.jpg');
    await uploadDocument('p1', { uri: 'file:///tmp/scan.pdf', name: 'scan.pdf' });
    expect(global.fetch.mock.calls.map(lang)).toEqual(['fr', 'fr']);
  });
});

describe('upload error metadata (402 paywall gates)', () => {
  test('uploadDocument attaches status, code, and feature so isUpgradeRequired works', async () => {
    global.__DEV__ = false;
    global.fetch = jest.fn(() => Promise.resolve(json(402, {
      detail: 'Upgrade to upload more documents',
      code: 'upgrade_required',
      feature: 'documents',
    })));

    const err = await uploadDocument('p1', { uri: 'file:///tmp/scan.pdf', name: 'scan.pdf' }).catch((e) => e);

    expect(err.message).toBe('Upgrade to upload more documents');
    expect(err.status).toBe(402);
    expect(err.code).toBe('upgrade_required');
    expect(err.feature).toBe('documents');
    expect(isUpgradeRequired(err)).toBe(true);
  });

  test('uploadImage attaches status, code, and feature on non-OK responses', async () => {
    global.__DEV__ = false;
    global.fetch = jest.fn(() => Promise.resolve(json(402, {
      detail: 'Upgrade required',
      code: 'upgrade_required',
      feature: 'photos',
    })));

    const err = await uploadImage('file:///tmp/photo.jpg').catch((e) => e);

    expect(err.status).toBe(402);
    expect(err.code).toBe('upgrade_required');
    expect(err.feature).toBe('photos');
    expect(isUpgradeRequired(err)).toBe(true);
  });
});

describe('dev-only tunnel bypass header', () => {
  test('omits bypass-tunnel-reminder in release builds across request, refresh, and uploads', async () => {
    global.__DEV__ = false;
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(200, { access_token: 'a2', refresh_token: 'r2' }))
      .mockResolvedValueOnce(json(200, []))
      .mockResolvedValueOnce(json(200, { url: '/storage/x.jpg' }))
      .mockResolvedValueOnce(json(200, { id: 'd1' }));

    await get('/pets');
    await uploadImage('file:///tmp/photo.jpg');
    await uploadDocument('p1', { uri: 'file:///tmp/scan.pdf', name: 'scan.pdf' });

    for (const [, init] of global.fetch.mock.calls) {
      expect(init.headers['bypass-tunnel-reminder']).toBeUndefined();
    }
  });

  test('includes bypass-tunnel-reminder in dev builds', async () => {
    global.__DEV__ = true;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue(json(200, []));

    await get('/pets');

    expect(global.fetch.mock.calls[0][1].headers['bypass-tunnel-reminder']).toBe('true');
  });
});

describe('netFetch timeouts and AbortError handling', () => {
  test('aborts stalled requests after timeoutMs and reports a networkError', async () => {
    global.__DEV__ = false;
    global.fetch = jest.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        reject(abortErr);
      });
    }));

    const err = await netFetch('https://api.test/slow', {}, { timeoutMs: 25 }).catch((e) => e);

    expect(err.isNetworkError).toBe(true);
    expect(err.message).toBe('Network error: Request timed out');
  });

  test('translates AbortError into a networkError', async () => {
    global.__DEV__ = false;
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    global.fetch = jest.fn(() => Promise.reject(abortErr));

    const err = await netFetch('https://api.test/abort', {}).catch((e) => e);

    expect(err.isNetworkError).toBe(true);
    expect(err.message).toContain('Network error:');
  });

  test('applies 15s default timeout to GETs, no client timeout to writes, and honors explicit timeoutMs overrides', async () => {
    global.__DEV__ = false;
    const spy = jest.spyOn(global, 'setTimeout');
    global.fetch = jest.fn().mockResolvedValue(json(200, { ok: true }));

    await post('/pets/1/documents/2/extract', undefined, { timeoutMs: 120000 });
    await post('/pets', { name: 'Rex' });
    await get('/pets');

    const timeouts = spy.mock.calls.map((c) => c[1]);
    expect(timeouts).toContain(120000);
    expect(timeouts).toContain(15000);
    expect(timeouts).not.toContain(30000);
    spy.mockRestore();
  });
});

describe('uploadDocument PDF MIME handling', () => {
  test('honors explicit file.mimeType and appends .pdf on web when filename lacks an extension', async () => {
    const { Platform } = require('react-native');
    const prevOS = Platform.OS;
    const prevFile = global.File;
    Platform.OS = 'web';
    const createdFiles = [];
    global.File = class MockFile {
      constructor(parts, name, opts) {
        this.parts = parts;
        this.name = name;
        this.type = opts?.type;
        createdFiles.push(this);
      }
    };
    global.__DEV__ = false;
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ blob: () => Promise.resolve({ type: '' }) })
      .mockResolvedValueOnce(json(201, { id: 'd1', mime: 'application/pdf' }));

    try {
      const doc = await uploadDocument(
        'p1',
        { uri: 'blob:http://localhost/abc', name: 'Lab report', mimeType: 'application/pdf' },
        { title: 'Lab report', category: 'lab' },
      );
      expect(doc).toEqual({ id: 'd1', mime: 'application/pdf' });
      expect(createdFiles[0]).toMatchObject({ name: 'Lab report.pdf', type: 'application/pdf' });
    } finally {
      Platform.OS = prevOS;
      global.File = prevFile;
    }
  });
});

describe('X-Device-Token header and persistence (#195)', () => {
  beforeEach(() => {
    global.__DEV__ = false;
    getDeviceToken.mockReset().mockResolvedValue('d'.repeat(64));
    storeDeviceToken.mockReset().mockResolvedValue(undefined);
    clearDeviceToken.mockReset().mockResolvedValue(undefined);
    clearTokens.mockReset().mockResolvedValue(undefined);
  });

  test.each([
    '/auth/login',
    '/auth/forgot-password',
    '/auth/reset-password',
    '/auth/refresh',
    '/auth/signup',
    '/auth/google',
    '/auth/apple',
    '/auth/login?source=retry',
  ])('sends X-Device-Token on %s when stored', async (path) => {
    global.fetch = jest.fn().mockResolvedValue(json(200, { status: 'ok' }));

    await post(path, {}, { skipAuth: true });

    expect(global.fetch.mock.calls[0][1].headers['X-Device-Token']).toBe('d'.repeat(64));
  });

  test.each([
    '/pets',
    '/users/me',
    '/auth/logout',
  ])('does not send X-Device-Token on %s', async (path) => {
    global.fetch = jest.fn().mockResolvedValue(json(200, {}));

    await get(path);

    expect(global.fetch.mock.calls[0][1].headers['X-Device-Token']).toBeUndefined();
    expect(getDeviceToken).not.toHaveBeenCalled();
  });

  test('omits X-Device-Token when none is stored or storage throws', async () => {
    global.fetch = jest.fn().mockResolvedValue(json(200, {}));

    getDeviceToken.mockResolvedValueOnce(null);
    await post('/auth/login', {}, { skipAuth: true });
    expect(global.fetch.mock.calls[0][1].headers['X-Device-Token']).toBeUndefined();

    getDeviceToken.mockRejectedValueOnce(new Error('keychain unavailable'));
    await post('/auth/login', {}, { skipAuth: true });
    expect(global.fetch.mock.calls[1][1].headers['X-Device-Token']).toBeUndefined();
  });

  test('refreshAccessToken sends X-Device-Token and persists returned device_token', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(
      json(200, { access_token: 'a2', refresh_token: 'r2', device_token: 'e'.repeat(64) }),
    );

    const token = await refreshAccessToken();

    expect(token).toBe('a2');
    expect(global.fetch.mock.calls[0][1].headers['X-Device-Token']).toBe('d'.repeat(64));
    expect(storeDeviceToken).toHaveBeenCalledWith('e'.repeat(64));
  });

  test('rejected refresh clears session tokens without clearing device token', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(json(401, { detail: 'Invalid refresh token' }));

    await expect(refreshAccessToken()).rejects.toThrow('SESSION_EXPIRED');
    expect(clearTokens).toHaveBeenCalled();
    expect(clearDeviceToken).not.toHaveBeenCalled();
  });
});
