import i18n from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import { AppState, Platform } from 'react-native';
import { getLocales } from 'expo-localization';
import { getPref, setPref } from '../services/prefs';
import { FOLLOW_DEVICE_LANGUAGE } from './rollout';
import en from './en.json';
import fr from './fr.json';
import es from './es.json';

// App i18n (CHW-188). English is the default and the fallback for every
// language other than French and Spanish. Translations are formal ("vous",
// "usted") and Spanish follows es-ES. User-entered data (pet names, typed
// breeds, notes, posts) is interpolated as-is, never translated.
//
// Screens import `useTranslation` from here (not from react-i18next) so the
// instance is always initialised before the first t() call.
//
// Hermes ships Intl.DateTimeFormat but not Intl.PluralRules: without a
// fallback i18next drops to its built-in `count === 1 ? 'one' : 'other'` rule,
// which turns French 0 into plural ("0 membres" instead of "0 membre").
// Provide a minimal CLDR-compliant PluralRules for our supported languages
// (en, fr, es) whenever the runtime lacks Intl.PluralRules.
export function createFallbackPluralRules() {
  return class FallbackPluralRules {
    constructor(locales = 'en', options = {}) {
      const raw = Array.isArray(locales) ? locales[0] : locales;
      const base = String(raw || 'en').toLowerCase().split(/[-_]/)[0];
      this._locale = base;
      this._type = options?.type === 'ordinal' ? 'ordinal' : 'cardinal';
    }

    resolvedOptions() {
      if (this._type === 'ordinal') {
        const pluralCategories = this._locale === 'en'
          ? ['one', 'two', 'few', 'other']
          : this._locale === 'fr'
            ? ['one', 'other']
            : ['other'];
        return { locale: this._locale, type: this._type, pluralCategories };
      }
      const pluralCategories = this._locale === 'fr' || this._locale === 'es'
        ? ['one', 'many', 'other']
        : ['one', 'other'];
      return { locale: this._locale, type: this._type, pluralCategories };
    }

    select(value) {
      const n = Math.abs(Number(value));
      if (!Number.isFinite(n)) return 'other';
      const i = Math.trunc(n);
      if (this._type === 'ordinal') {
        if (this._locale === 'en') {
          const mod10 = i % 10;
          const mod100 = i % 100;
          if (mod10 === 1 && mod100 !== 11) return 'one';
          if (mod10 === 2 && mod100 !== 12) return 'two';
          if (mod10 === 3 && mod100 !== 13) return 'few';
          return 'other';
        }
        if (this._locale === 'fr') return i === 1 && n === i ? 'one' : 'other';
        return 'other';
      }
      if (this._locale === 'fr') {
        if (i === 0 || i === 1) return 'one';
        if (i !== 0 && i % 1000000 === 0 && n === i) return 'many';
        return 'other';
      }
      if (this._locale === 'es') {
        if (n === 1) return 'one';
        if (i !== 0 && i % 1000000 === 0 && n === i) return 'many';
        return 'other';
      }
      return n === 1 ? 'one' : 'other';
    }
  };
}

export function ensurePluralRules(intlObj = typeof Intl !== 'undefined' ? Intl : null) {
  if (!intlObj || typeof intlObj.PluralRules === 'function') return false;
  try {
    intlObj.PluralRules = createFallbackPluralRules();
    return true;
  } catch {
    return false;
  }
}

ensurePluralRules();

export { useTranslation };

export const SUPPORTED_LANGUAGES = ['en', 'fr', 'es'];
/**
 * What the Language setting can hold: follow the device, or a fixed language.
 * 'device' is only offered once device detection is rolled out (./rollout).
 */
export const LANGUAGE_CHOICES = FOLLOW_DEVICE_LANGUAGE ? ['device', ...SUPPORTED_LANGUAGES] : [...SUPPORTED_LANGUAGES];
export const LANGUAGE_PREF = 'language';
/** The device language code last seen, to notice when the phone's language changes. */
export const DEVICE_SEEN_PREF = 'languageDeviceSeen';
const DEFAULT_CHOICE = FOLLOW_DEVICE_LANGUAGE ? 'device' : 'en';

// The Intl locale each language formats dates with. en stays en-US so English
// dates and times read exactly as they did before i18n.
const INTL_LOCALES = { en: 'en-US', fr: 'fr-FR', es: 'es-ES' };

const supported = (code) => (SUPPORTED_LANGUAGES.includes(code) ? code : null);

/** The device's first language if the app speaks it, else English. */
export function deviceLanguage() {
  try {
    return supported(getLocales()?.[0]?.languageCode) ?? 'en';
  } catch {
    return 'en';
  }
}

// The language shown before (or without) a fixed choice: the device's while
// detection is rolled out, English until then.
const startLanguage = () => (FOLLOW_DEVICE_LANGUAGE ? deviceLanguage() : 'en');
const normalizeChoice = (c) => (LANGUAGE_CHOICES.includes(c) ? c : DEFAULT_CHOICE);

let choice = DEFAULT_CHOICE;
const resolveChoice = (c) => (c === 'device' ? startLanguage() : supported(c) ?? startLanguage());

// The device's own first language code, any language (not only the ones the
// app speaks): a phone going from German to English is a change too.
function rawDeviceLanguage() {
  try {
    return getLocales()?.[0]?.languageCode ?? null;
  } catch {
    return null;
  }
}

let deviceSeen = null;
const choiceListeners = new Set();
const externalLocaleListeners = new Set();

function notifyChoice() {
  choiceListeners.forEach((fn) => fn(choice));
}

function notifyExternalLocale(lng) {
  externalLocaleListeners.forEach((fn) => fn(lng));
}

/** Subscribe to Language setting changes ('device' | 'en' | 'fr' | 'es'). */
export function subscribeLanguageChoice(listener) {
  choiceListeners.add(listener);
  return () => choiceListeners.delete(listener);
}

/**
 * Subscribe to locale changes triggered outside Profile (e.g. Android
 * foreground switch after changing phone or per-app language).
 */
export function subscribeExternalLocaleChange(listener) {
  externalLocaleListeners.add(listener);
  return () => externalLocaleListeners.delete(listener);
}

// Latest change wins (CHW-189). The phone has its own per-app language setting
// for PawPawCare (Android 13+, iOS Settings) next to Profile → Language. When
// the device language changes after a fixed choice was made there — the phone's
// language or that per-app setting, which the app sees the same way — the
// setting goes back to "Device default", so the screens match the system
// prompts. A choice made in Profile afterwards wins again. The first sighting
// (a fresh install, or the update that added this) only records the language.
// Saving is best-effort, like the rest of the setting. Checked at launch (iOS
// restarts the app on a change) and, on Android, on return to the foreground:
// changing either setting leaves the app first.
function noteDeviceLanguage() {
  const now = rawDeviceLanguage();
  if (!FOLLOW_DEVICE_LANGUAGE || now == null || now === deviceSeen) return;
  const changed = deviceSeen != null && choice !== 'device';
  deviceSeen = now;
  setPref(DEVICE_SEEN_PREF, now).catch(() => {});
  if (changed) {
    choice = 'device';
    setPref(LANGUAGE_PREF, choice).catch(() => {});
    notifyChoice();
  }
}

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, fr: { translation: fr }, es: { translation: es } },
  lng: startLanguage(),
  fallbackLng: 'en',
  supportedLngs: SUPPORTED_LANGUAGES,
  interpolation: { escapeValue: false }, // React already escapes
  initAsync: false, // resources are bundled: init synchronously, before any render
  react: { useSuspense: false },
});

// Defense in depth if global Intl is absent or non-extensible: wire the same
// CLDR fallback directly into i18next's pluralResolver.
if (typeof Intl === 'undefined' || typeof Intl.PluralRules !== 'function') {
  const Fallback = createFallbackPluralRules();
  const resolver = i18n.services?.pluralResolver;
  if (resolver) {
    resolver.clearCache?.();
    resolver.getRule = (code, options = {}) =>
      new Fallback(code === 'dev' ? 'en' : code, { type: options?.ordinal ? 'ordinal' : 'cardinal' });
  }
}

/** The language the app is showing right now: 'en' | 'fr' | 'es'. */
export function currentLocale() {
  return supported(i18n.resolvedLanguage) ?? supported(i18n.language) ?? 'en';
}

/** BCP 47 tag for Intl formatting in the current language ('en-US', 'fr-FR', 'es-ES'). */
export function intlLocale() {
  return INTL_LOCALES[currentLocale()];
}

/**
 * The language shown ('en' | 'fr' | 'es'), re-rendering the caller when it
 * changes. Every screen that shows utils/dates output calls it — tabs and
 * stacked screens stay mounted, so without it a language switch would leave
 * their dates and times in the old language — and memos that build date
 * strings list it in their deps.
 */
export function useLocale() {
  useTranslation(); // subscribes to languageChanged
  return currentLocale();
}

/** The saved Language setting: 'device' | 'en' | 'fr' | 'es' ('device' only once rolled out). */
export function languageChoice() {
  return choice;
}

/**
 * Apply and persist a Language setting. The app re-renders in the new
 * language straight away (react-i18next listens to languageChanged).
 * Resolves to the language now shown.
 */
export async function setLanguageChoice(next) {
  choice = normalizeChoice(next);
  if (FOLLOW_DEVICE_LANGUAGE) {
    const now = rawDeviceLanguage();
    if (now != null && now !== deviceSeen) {
      deviceSeen = now;
      setPref(DEVICE_SEEN_PREF, now).catch(() => {});
    }
  }
  const lng = resolveChoice(choice);
  if (lng !== i18n.language) await i18n.changeLanguage(lng);
  notifyChoice();
  await setPref(LANGUAGE_PREF, choice);
  return lng;
}

let initPromise = null;
let appStateSub = null;

/**
 * Load the saved Language setting (the instance itself is already initialised
 * at import, in the device language once detection is rolled out, else in
 * English). On Android the app is not restarted when the device language
 * changes, so it is re-read whenever the app comes back to the foreground; a
 * change there also ends a fixed choice (noteDeviceLanguage). iOS restarts
 * the app on a language change. Idempotent.
 */
export function initI18n() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const [saved, seen] = await Promise.all([getPref(LANGUAGE_PREF, DEFAULT_CHOICE), getPref(DEVICE_SEEN_PREF, null)]);
    choice = normalizeChoice(saved);
    deviceSeen = seen;
    noteDeviceLanguage();
    notifyChoice();
    const lng = resolveChoice(choice);
    if (lng !== i18n.language) await i18n.changeLanguage(lng);
    if (FOLLOW_DEVICE_LANGUAGE && Platform.OS === 'android' && !appStateSub) {
      appStateSub = AppState.addEventListener('change', (state) => {
        if (state !== 'active') return;
        noteDeviceLanguage();
        if (choice !== 'device') return;
        const device = deviceLanguage();
        if (device !== i18n.language) {
          Promise.resolve(i18n.changeLanguage(device))
            .then(() => notifyExternalLocale(device))
            .catch(() => {});
        }
      });
    }
    return lng;
  })().catch(() => currentLocale()); // a failed pref read keeps the start language
  return initPromise;
}

export default i18n;
