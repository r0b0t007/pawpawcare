import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Image as RNImage } from 'react-native';

describe('AppImage', () => {
  afterEach(() => {
    jest.resetModules();
    jest.restoreAllMocks();
  });

  it('uses expo-image with memory-disk caching and 150ms crossfade for remote images', () => {
    const spy = jest.fn(() => null);
    spy.clearDiskCache = jest.fn(() => Promise.resolve(true));
    spy.clearMemoryCache = jest.fn(() => Promise.resolve(true));

    let AppImage;
    jest.isolateModules(() => {
      jest.doMock('expo-image', () => ({ Image: spy }));
      AppImage = require('../AppImage').default;
    });

    act(() => {
      TestRenderer.create(
        <AppImage
          source={{ uri: 'https://cdn.pawpawcare.app/pets/luna.jpg' }}
          resizeMode="stretch"
          recyclingKey="pet-1"
          style={{ width: 100, height: 100 }}
        />,
      );
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const props = spy.mock.calls[0][0];
    expect(props.contentFit).toBe('fill');
    expect(props.cachePolicy).toBe('memory-disk');
    expect(props.transition).toBe(150);
    expect(props.recyclingKey).toBe('pet-1');
  });

  it('skips disk cache and fade transition for local file URIs and static assets', () => {
    const spy = jest.fn(() => null);

    let AppImage;
    jest.isolateModules(() => {
      jest.doMock('expo-image', () => ({ Image: spy }));
      AppImage = require('../AppImage').default;
    });

    act(() => {
      TestRenderer.create(<AppImage source={{ uri: 'file:///tmp/preview.jpg' }} style={{ width: 80, height: 80 }} />);
      TestRenderer.create(<AppImage source={42} contentFit="contain" style={{ width: 44, height: 44 }} />);
    });

    expect(spy.mock.calls[0][0]).toMatchObject({ cachePolicy: 'none', transition: 0, contentFit: 'cover' });
    expect(spy.mock.calls[1][0]).toMatchObject({ cachePolicy: 'none', transition: 0, contentFit: 'contain' });
  });

  it('falls back cleanly to React Native Image when expo-image is unavailable', () => {
    let AppImage;
    let clearImageCache;
    jest.isolateModules(() => {
      jest.doMock('expo-image', () => {
        throw new Error('Cannot find native module ExpoImage');
      });
      ({ default: AppImage, clearImageCache } = require('../AppImage'));
    });

    let tree;
    act(() => {
      tree = TestRenderer.create(
        <AppImage source={{ uri: 'https://cdn.pawpawcare.app/pets/luna.jpg' }} contentFit="fill" />,
      );
    });

    const img = tree.root.findByType(RNImage);
    expect(img.props.resizeMode).toBe('stretch');
    return expect(clearImageCache()).resolves.toBeUndefined();
  });

  it('clearImageCache clears both disk and memory caches and never throws', async () => {
    const clearDiskCache = jest.fn(() => Promise.reject(new Error('disk busy')));
    const clearMemoryCache = jest.fn(() => Promise.resolve(true));

    let clearImageCache;
    jest.isolateModules(() => {
      jest.doMock('expo-image', () => ({
        Image: Object.assign(() => null, { clearDiskCache, clearMemoryCache }),
      }));
      ({ clearImageCache } = require('../AppImage'));
    });

    await expect(clearImageCache()).resolves.toBeUndefined();
    expect(clearDiskCache).toHaveBeenCalledTimes(1);
    expect(clearMemoryCache).toHaveBeenCalledTimes(1);
  });
});
