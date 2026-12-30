// CHW-195: the App Store (store.config.json, pushed with `eas metadata:push`)
// and Google Play (fastlane/metadata/android/<locale>/) listings in English,
// French and Spanish. The stores reject or truncate text over their limits,
// so every limit and keyword rule is checked here, per language.
const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');
// App Store locale → Google Play folder. Latin America: the App Store serves it
// from es-MX, Google Play from es-419.
const PLAY_DIR = { 'en-US': 'en-US', 'fr-FR': 'fr-FR', 'es-ES': 'es-ES', 'es-MX': 'es-419' };
const LOCALES = Object.keys(PLAY_DIR);
const store = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'store.config.json'), 'utf8'));
// Read as-is: an upload tool may send the file verbatim, trailing newline
// included, and a 30-character title plus "\n" is over the limit.
const play = (locale, file) =>
  fs.readFileSync(path.join(FRONTEND, 'fastlane', 'metadata', 'android', PLAY_DIR[locale], file), 'utf8');
// Characters ("é" is one). The keyword field is also checked in UTF-8 bytes,
// the stricter way its 100 limit is sometimes counted.
const len = (s) => [...s].length;
const bytes = (s) => Buffer.byteLength(s, 'utf8');
const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

describe.each(LOCALES)('%s', (locale) => {
  const info = store.apple.info[locale];

  test('App Store: title and subtitle fit (30), promo text (170), description (4000)', () => {
    expect(info).toBeDefined();
    expect(len(info.title)).toBeLessThanOrEqual(30);
    expect(len(info.subtitle)).toBeLessThanOrEqual(30);
    expect(len(info.promoText)).toBeLessThanOrEqual(170);
    expect(len(info.description)).toBeLessThanOrEqual(4000);
    expect(info.title).toMatch(/^PawPawCare\b/);
  });

  // EAS Metadata takes keywords as a list (unique items); App Store Connect
  // joins them with commas into one field of at most 100 characters.
  test('App Store keywords: a unique list within 100 characters, nothing repeated from the title', () => {
    const terms = info.keywords;
    expect(Array.isArray(terms)).toBe(true);
    expect(len(terms.join(','))).toBeLessThanOrEqual(100);
    expect(bytes(terms.join(','))).toBeLessThanOrEqual(100);
    expect(new Set(terms).size).toBe(terms.length);
    terms.forEach((term) => expect(term).toMatch(/^[^,\s](?:[^,]*[^,\s])?$/));
    // Apple already indexes the title and subtitle, so repeating one of their
    // words wastes space — singular/plural and masculine/feminine included
    // ("veterinario" next to "veterinaria").
    const stem = (w) => w.replace(/(es|s|a|o|e)$/u, '');
    const taken = new Set([...words(info.title), ...words(info.subtitle)].map(stem));
    expect(terms.filter((term) => words(term).some((w) => taken.has(stem(w))))).toEqual([]);
  });

  test('App Store links are https on pawpawcare.app', () => {
    for (const key of ['privacyPolicyUrl', 'supportUrl', 'marketingUrl']) {
      expect(info[key]).toMatch(/^https:\/\/pawpawcare\.app\//);
    }
  });

  test('Google Play files have no leading or trailing whitespace', () => {
    for (const file of ['title.txt', 'short_description.txt', 'full_description.txt']) {
      const text = play(locale, file);
      expect(text).toBe(text.trim());
    }
  });

  test('Google Play: title (30), short description (80), full description (4000)', () => {
    expect(len(play(locale, 'title.txt'))).toBeLessThanOrEqual(30);
    expect(len(play(locale, 'short_description.txt'))).toBeLessThanOrEqual(80);
    expect(len(play(locale, 'full_description.txt'))).toBeLessThanOrEqual(4000);
  });

  test('both stores tell the same story: same title, same full description', () => {
    expect(play(locale, 'title.txt')).toBe(info.title);
    expect(play(locale, 'full_description.txt')).toBe(info.description);
  });
});

test('every App Store locale has a Play listing and the reverse (no orphan folder)', () => {
  expect(Object.keys(store.apple.info).sort()).toEqual(LOCALES.slice().sort());
  const folders = fs.readdirSync(path.join(FRONTEND, 'fastlane', 'metadata', 'android')).sort();
  expect(folders).toEqual(Object.values(PLAY_DIR).sort());
});

test('Latin American Spanish is the Spain copy with Spain-only words swapped', () => {
  const spain = store.apple.info['es-ES'].description;
  const latam = store.apple.info['es-MX'].description;
  expect(latam).not.toMatch(/\bcoste\b/);
  expect(latam).toBe(spain.replace('el coste', 'el costo'));
});

function readPngHeader(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    colorType: buf.readUInt8(25), // 2 = RGB (no alpha), 6 = RGBA
    bytes: buf.length,
  };
}

test('Google Play graphics meet exact Console pixel, format, and size specs', () => {
  const imagesDir = path.join(FRONTEND, 'fastlane', 'metadata', 'android', 'en-US', 'images');

  const icon = readPngHeader(path.join(imagesDir, 'icon.png'));
  expect(icon.width).toBe(512);
  expect(icon.height).toBe(512);
  expect(icon.colorType).toBe(6); // 32-bit PNG (Play Console spec)
  expect(icon.bytes).toBeLessThanOrEqual(1024 * 1024);

  const feature = readPngHeader(path.join(imagesDir, 'featureGraphic.png'));
  expect(feature.width).toBe(1024);
  expect(feature.height).toBe(500);
  expect(feature.colorType).toBe(2); // 24-bit PNG without alpha
  expect(feature.bytes).toBeLessThanOrEqual(15 * 1024 * 1024);

  const shotsDir = path.join(imagesDir, 'phoneScreenshots');
  const allEntries = fs.readdirSync(shotsDir).filter((f) => !f.startsWith('.')).sort();
  expect(allEntries.every((f) => f.endsWith('.png'))).toBe(true);
  const shots = allEntries;
  expect(shots.length).toBeGreaterThanOrEqual(2);
  expect(shots.length).toBeLessThanOrEqual(8);
  for (const shot of shots) {
    const info = readPngHeader(path.join(shotsDir, shot));
    const shortest = Math.min(info.width, info.height);
    const longest = Math.max(info.width, info.height);
    expect(info.colorType).toBe(2); // 24-bit PNG without alpha
    expect(shortest).toBeGreaterThanOrEqual(1080);
    expect(longest).toBeLessThanOrEqual(3840);
    expect(longest / shortest).toBeLessThanOrEqual(2.0);
    expect(info.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
  }
});
