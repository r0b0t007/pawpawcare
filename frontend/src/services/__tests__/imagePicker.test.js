jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));
jest.mock('../api', () => ({
  uploadImage: jest.fn(),
}));

import * as DocumentPicker from 'expo-document-picker';
import { MAX_DOCUMENT_BYTES, pickRecordDocument } from '../imagePicker';

describe('pickRecordDocument', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
  });

  test('returns canceled when user dismisses the document picker', async () => {
    DocumentPicker.getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: null });
    await expect(pickRecordDocument()).resolves.toEqual({ canceled: true });
  });

  test('rejects documents larger than the 10 MB backend limit before uploading', async () => {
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
