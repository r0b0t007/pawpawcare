const mockDeletedUris = [];

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));
jest.mock('expo-file-system', () => ({
  File: class MockFile {
    constructor(uri) {
      this.uri = uri;
      this.exists = true;
    }
    delete() {
      mockDeletedUris.push(this.uri);
    }
  },
}));
jest.mock('../api', () => ({
  uploadImage: jest.fn(),
}));

import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import {
  MAX_DOCUMENT_BYTES,
  cleanupPickedDocument,
  clearPickedDocumentCache,
  pickRecordDocument,
  pickRecordImage,
} from '../imagePicker';

describe('pickRecordDocument & pickRecordImage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeletedUris.length = 0;
    clearPickedDocumentCache();
    mockDeletedUris.length = 0;
  });

  test('picks a PDF file and returns uri, name, mimeType, and size', async () => {
    DocumentPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/bloodwork.pdf',
          name: 'bloodwork.pdf',
          mimeType: 'application/pdf',
          size: 420_000,
        },
      ],
    });

    const result = await pickRecordDocument();

    expect(DocumentPicker.getDocumentAsync).toHaveBeenCalledWith({
      type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      copyToCacheDirectory: true,
      multiple: false,
      base64: false,
    });
    expect(result).toEqual({
      uri: 'file:///cache/bloodwork.pdf',
      name: 'bloodwork.pdf',
      mimeType: 'application/pdf',
      size: 420_000,
      file: undefined,
    });

    cleanupPickedDocument(result.uri);
    expect(mockDeletedUris).toEqual(['file:///cache/bloodwork.pdf']);
  });

  test('returns canceled when user dismisses the document picker', async () => {
    DocumentPicker.getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: null });
    await expect(pickRecordDocument()).resolves.toEqual({ canceled: true });
  });

  test('rejects documents larger than the 10 MB backend limit and deletes the cached copy immediately', async () => {
    DocumentPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/huge-scan.pdf',
          name: 'huge-scan.pdf',
          mimeType: 'application/pdf',
          size: MAX_DOCUMENT_BYTES + 1,
        },
      ],
    });

    await expect(pickRecordDocument()).resolves.toEqual({
      error: 'too_large',
      size: MAX_DOCUMENT_BYTES + 1,
      maxBytes: MAX_DOCUMENT_BYTES,
    });
    expect(mockDeletedUris).toEqual(['file:///cache/huge-scan.pdf']);
  });

  test('rejects photos larger than the 10 MB backend limit in pickRecordImage', async () => {
    ImagePicker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/huge-photo.jpg',
          fileName: 'huge-photo.jpg',
          mimeType: 'image/jpeg',
          fileSize: MAX_DOCUMENT_BYTES + 10,
        },
      ],
    });

    await expect(pickRecordImage()).resolves.toEqual({
      error: 'too_large',
      size: MAX_DOCUMENT_BYTES + 10,
      maxBytes: MAX_DOCUMENT_BYTES,
    });
  });

  test('clearPickedDocumentCache removes all tracked cached documents on sign-out', async () => {
    DocumentPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/doc-a.pdf', name: 'doc-a.pdf', mimeType: 'application/pdf', size: 100 }],
    });
    await pickRecordDocument();

    clearPickedDocumentCache();
    expect(mockDeletedUris).toEqual(['file:///cache/doc-a.pdf']);
  });

  test('returns pick_failed when the native picker rejects', async () => {
    DocumentPicker.getDocumentAsync.mockRejectedValueOnce(new Error('picker crashed'));
    await expect(pickRecordDocument()).resolves.toEqual({ error: 'pick_failed' });
  });

  test('returns unavailable when expo-document-picker native module is missing', async () => {
    const missingFactory = jest.fn(() => {
      throw new Error('Cannot find native module ExpoDocumentPicker');
    });
    jest.resetModules();
    let isolatedPick;
    jest.isolateModules(() => {
      jest.doMock('expo-document-picker', missingFactory);
      ({ pickRecordDocument: isolatedPick } = require('../imagePicker'));
    });

    expect(missingFactory).toHaveBeenCalledTimes(1);
    await expect(isolatedPick()).resolves.toEqual({ error: 'unavailable' });
  });
});
