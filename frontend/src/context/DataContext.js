import React, {
  createContext, useContext, useReducer, useEffect, useMemo, useRef,
} from 'react';
import { AppState } from 'react-native';
import { hashKey, isCancelledError, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext';
import { PET_COLOR_PAIRS } from '../theme';

const PET_BGS = PET_COLOR_PAIRS.map((p) => p.bg);
import { get, post, patch, put, del, uploadDocument, EXTRACTION_TIMEOUT_MS } from '../services/api';
import { cancelAllLocalReminders, scheduleLocalReminders } from '../services/notifications';
import { track } from '../services/analytics';
import { getPref, setPref } from '../services/prefs';
import { noteGoodMoment } from '../services/storeReview';
import { addDoseDay, dayKey } from '../utils/streaks';
import { addDoseCount, mergeDoseHistory } from '../utils/doses';
import { vaxStatusOn } from '../utils/vaccines';
import { parseDecimal } from '../utils/numbers';
import { useTickAt } from '../hooks/useTickAt';
import { useQueryCacheData } from '../hooks/useQueryCacheData';
import {
  petsKeys, petRecordsKeys, remindersKeys, gamificationKeys, subscriptionKeys, communityKeys, invitesKeys, lostPetsKeys, notificationsKeys,
  vaultKeys,
} from '../hooks/queryKeys';
import i18n from '../i18n';

const DataContext = createContext(null);

// ── Date helpers ──────────────────────────────────────────────────────────────

const parseToISO = (str) => {
  if (!str?.trim()) return null;
  const trimmed = str.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const d = new Date(trimmed);
  if (!isNaN(d.getTime())) return dayKey(d);
  const fallback = new Date();
  fallback.setDate(fallback.getDate() + 30);
  return dayKey(fallback);
};

// ── API → frontend shape mappers ──────────────────────────────────────────────

const toVax = (v) => {
  // Same rule as the midnight rollover (rollVaxStatus): a freshly added
  // past-dated record lands in "Needs attention" immediately.
  const status = vaxStatusOn(v.status, v.due_date);
  return {
    id: v.id,
    name: v.name,
    // Keep ISO (YYYY-MM-DD): every consumer parses (`${dueDate}T12:00:00`)
    // or sorts (localeCompare) this field — a locale display string here broke
    // both on Hermes, silently hiding fresh records from the Health hub and
    // Dashboard until a full re-login reloaded them. Format only at display
    // time (see formatDisplay/shortDate in the screens).
    dueDate: v.due_date || null,
    status,
    administeredDate: v.administered_date || null,
    notes: v.notes || null,
  };
};

const toAct = (a) => ({
  id: a.id,
  name: a.name,
  duration: a.duration ? parseInt(a.duration) || 30 : 30,
  timeOfDay: a.time_of_day || 'morning',
  icon: a.icon || 'run',
});

const toFood = (f) => ({ id: f.id, name: f.name });

const toWeight = (w) => ({
  id: w.id,
  weight: w.weight,
  unit: w.unit || 'kg',
  loggedAt: w.logged_at,
  notes: w.notes || null,
});

const toExpense = (e) => ({
  id: e.id,
  category: e.category || 'other',
  amount: e.amount,
  incurredOn: e.incurred_on,
  notes: e.notes || null,
});

const toMed = (m) => ({
  id: m.id,
  name: m.name,
  dosage: m.dosage || null,
  frequency: m.frequency || 'daily',
  times: Array.isArray(m.times) ? m.times : [],
  startDate: m.start_date || null,
  endDate: m.end_date || null,
  notes: m.notes || null,
  active: m.active !== false,
  lastAdministeredAt: m.last_administered_at || null,
});

export const toPet = (apiPet, opts = {}) => {
  const {
    vaccinations = [], activities = [], foods = [], medications = [], weights = [], expenses = [], index = 0,
  } = opts;
  return {
  id: apiPet.id,
  ownerId: apiPet.owner_id,
  name: apiPet.name,
  type: apiPet.type,
  breed: apiPet.breed,
  age: apiPet.age,
  birthday: apiPet.birthday,
  adoptedOn: apiPet.adopted_on || null, // "gotcha day" — drives care anniversaries
  weight: apiPet.weight?.toString() ?? null,
  weightUnit: apiPet.weight_unit || 'kg',
  gender: apiPet.gender,
  microchipped: apiPet.microchipped,
  color: apiPet.color || PET_BGS[index % PET_BGS.length],
  avatarUrl: apiPet.avatar_url || null,
  vaccinations: vaccinations.map(toVax),
  activities: activities.map(toAct),
  favoriteFoods: foods.map(toFood),
  medications: medications.map(toMed),
  weights: weights.map(toWeight),
  expenses: expenses.map(toExpense),
  healthStats: {
    heartRate: apiPet.heart_rate || 0,
    weightStatus: apiPet.weight ? 'Ideal' : 'Unknown',
    activityLevel: apiPet.activity_level || 'Low',
    lastCheckup: 'Unknown',
    nextVax: 'Not set',
  },
  createdAt: apiPet.created_at,
  };
};

export const toPost = (p) => ({
  id: p.id,
  authorId: p.author_id,
  authorName: p.author_name || i18n.t('common.unknown'),
  content: p.content,
  paws: p.paw_count ?? 0,
  pawedBy: p.pawed_by_me ? ['me'] : [],
  pawedByMe: p.pawed_by_me,
  comments: p.comment_count ?? 0,
  imageUrl: p.image_url || null,
  // I reported this post → the feed renders it collapsed with an Undo.
  reportedByMe: !!p.reported_by_me,
  createdAt: p.created_at,
});

export const toGroup = (g) => ({
  id: g.id,
  name: g.name,
  description: g.description,
  location: g.location || 'Global',
  icon: g.icon,
  members: g.member_count,
  isJoined: g.is_member,
});

export const toLostPet = (r) => ({
  id: r.id,
  petId: r.pet_id,
  petName: r.pet_name || i18n.t('common.aPet'),
  petType: r.pet_type,
  petColor: r.pet_color,
  status: r.status,
  reporterName: r.reporter_name,
  reportedBy: r.reported_by,
  // On a pet I own or share (whoever filed it), or filed by me (CHW-277).
  isMine: r.is_mine,
  lastSeenLocation: r.last_seen_location,
  lastSeenAt: r.last_seen_at,
  description: r.description,
  contactPhone: r.contact_phone,
  photoUrl: r.photo_url,
  createdAt: r.created_at,
});

// An invitation addressed to me (someone shared their pet with my email).
export const toInvite = (i) => ({
  id: i.id,
  petId: i.pet_id,
  petName: i.pet?.name || i18n.t('common.aPetLower'),
  petType: i.pet?.type || null,
  petColor: i.pet?.color || null,
  email: i.email,
  inviterName: i.inviter?.name || i18n.t('common.someone'),
  inviterEmail: i.inviter?.email || null,
  createdAt: i.created_at,
});

// Medical records vault — read per pet through useVault.js, not kept in
// global pet state.
export const toClinic = (c) => ({
  id: c.id,
  petId: c.pet_id,
  name: c.name,
  vetName: c.vet_name || null,
  phone: c.phone || null,
  email: c.email || null,
  address: c.address || null,
  notes: c.notes || null,
});

export const toAppointment = (a) => ({
  id: a.id,
  petId: a.pet_id,
  clinicId: a.clinic_id || null,
  clinicName: a.clinic_name || null,
  title: a.title,
  scheduledAt: a.scheduled_at,
  status: a.status,
  notes: a.notes || null,
});

export const toDocument = (d) => ({
  id: d.id,
  petId: d.pet_id,
  appointmentId: d.appointment_id || null,
  clinicId: d.clinic_id || null,
  title: d.title,
  category: d.category || 'other',
  mime: d.mime || null,
  sizeBytes: d.size_bytes || null,
  createdAt: d.created_at,
  // AI intake — `extraction` keeps the raw snake_case suggestion payload as
  // stored server-side (the review sheet builds the apply request from it).
  extractionStatus: d.extraction_status || 'none',
  extraction: d.extraction || null,
  extractedAt: d.extracted_at || null,
});

// A minute and a half after a reminder fires: time for the server's scheduler
// (every minute) to advance a recurring reminder's next_fire_at.
const REMINDER_REFETCH_DELAY = 90000;

// ── Reducer ───────────────────────────────────────────────────────────────────

function dataReducer(state, action) {
  switch (action.type) {
    case 'SET_DATA_LOADED': return { ...state, dataLoaded: action.payload };
    // Trust: when the store last successfully synced with the server (ms
    // epoch, or null before the first sync / after logout).
    case 'SET_LAST_SYNCED':   return { ...state, lastSyncedAt: action.payload };
    // Device-local dose-day history per medication id ({ [medId]: ['YYYY-MM-DD'] })
    // — drives the daily-med streak until the Phase-2 server summary exists.
    case 'SET_MED_DOSE_DAYS': return { ...state, medDoseDays: action.payload };
    // Device-local doses per medication per day ({ [medId]: { 'YYYY-MM-DD': n } })
    // — lets a twice-daily med read "1 of 2" instead of done after one dose.
    case 'SET_MED_DOSE_COUNTS': return { ...state, medDoseCounts: action.payload };
    // Stored history merged into the CURRENT in-memory maps (never replacing
    // them): a dose logged just before a refresh may not be persisted yet.
    case 'HYDRATE_DOSES': {
      const { doseDays, doseCounts } = mergeDoseHistory(
        action.payload.stored,
        { doseDays: state.medDoseDays, doseCounts: state.medDoseCounts },
        action.payload.medIds,
      );
      return { ...state, medDoseDays: doseDays, medDoseCounts: doseCounts };
    }
    // A saved dose, applied to the CURRENT state (not a snapshot captured
    // when the request started) so two doses logged at once both land. The
    // med's lastAdministeredAt is written into the pet records the same way
    // (see logMedicationDose).
    case 'DOSE_LOGGED': {
      const { medId, at } = action.payload;
      return {
        ...state,
        medDoseDays: { ...state.medDoseDays, [medId]: addDoseDay(state.medDoseDays[medId], at) },
        medDoseCounts: addDoseCount(state.medDoseCounts, medId, at),
      };
    }
    default:           return state;
  }
}

// Stable while no pet records are cached, so readers' memos don't rerun.
const NO_PETS = [];

// ── Pet records query ──

// API resource → field on the mapped pet (toPet's option names match the
// resources except foods → favoriteFoods).
const PET_FIELDS = {
  vaccinations: 'vaccinations', activities: 'activities', foods: 'favoriteFoods',
  medications: 'medications', weights: 'weights', expenses: 'expenses',
};
const PET_RESOURCES = Object.keys(PET_FIELDS);
export const PET_RECORDS_URL = `/pets?include=${PET_RESOURCES.join(',')}`;

// Requests that failed in the last load, per records query (by key hash): a
// partial load still returns its pets, so the count travels beside them. Read
// once by the sign-in load (takePetLoadFailures), dropped at logout.
const petLoadFailures = new Map();
// The newest records fetch per query (by key hash). A cancelled queryFn keeps
// running to its end; once a newer fetch has started, its side effects (Home's
// early names, the failure count) would overwrite the newer fetch's.
const petFetchGeneration = new Map();
const takePetLoadFailures = (queryKey) => {
  const hash = hashKey(queryKey);
  const failures = petLoadFailures.get(hash) ?? 0;
  petLoadFailures.delete(hash);
  return failures;
};

// Every pet with its six sub-resources in one bulk request (`GET /pets?include=...`).
// If an older server (or unit-test stub) returns bare pets without embedded
// arrays, gracefully falls back to the legacy 1 + 6N fan-out where any failed
// sub-resource preserves that pet's last good copy or marks it in `pet.missing`.
export async function fetchPetRecords(queryClient, queryKey) {
  const hash = hashKey(queryKey);
  const generation = (petFetchGeneration.get(hash) ?? 0) + 1;
  petFetchGeneration.set(hash, generation);
  const newest = () => petFetchGeneration.get(hash) === generation;
  const apiPets = await get(PET_RECORDS_URL);
  // Home's early row (usePetsQuery) shows these names while the rest loads —
  // unless logout removed this query meanwhile, or a newer fetch replaced
  // this one (its older list must not overwrite the newer one's).
  if (newest() && queryClient.getQueryCache().find({ queryKey, exact: true })) {
    queryClient.setQueryData(petsKeys.all, apiPets.map((apiPet, index) => toPet(apiPet, { index })));
  }

  const isHydrated = Array.isArray(apiPets)
    && apiPets.every((p) => PET_RESOURCES.every((r) => Array.isArray(p?.[r])));
  if (isHydrated) {
    if (newest()) petLoadFailures.set(hash, 0);
    return apiPets.map((apiPet, i) =>
      toPet(apiPet, {
        ...Object.fromEntries(PET_RESOURCES.map((r) => [r, apiPet[r]])),
        index: i,
      })
    );
  }

  const previous = new Map((queryClient.getQueryData(queryKey) ?? NO_PETS).map((p) => [p.id, p]));
  const failures = [];
  const fetchList = (petId, resource) =>
    get(`/pets/${petId}/${resource}`).catch((err) => {
      // An expired session ends the load (and signs out) at once, instead of
      // after every other request has failed the same way.
      if (err?.message === 'SESSION_EXPIRED') throw err;
      failures.push(err);
      return null;
    });
  const buildPet = (apiPet, i, lists) => {
    const loaded = Object.fromEntries(Object.entries(lists).filter(([, list]) => list));
    const pet = toPet(apiPet, { ...loaded, index: i });
    const old = previous.get(apiPet.id);
    const missing = [];
    for (const [resource, field] of Object.entries(PET_FIELDS)) {
      if (loaded[resource]) continue;
      if (old) pet[field] = old[field];
      if (!old || old.missing?.includes(field)) missing.push(field);
    }
    if (missing.length) pet.missing = missing;
    return pet;
  };

  const listsByPet = await Promise.all(
    apiPets.map((p) => Promise.all(PET_RESOURCES.map((r) => fetchList(p.id, r))))
  );
  if (newest()) petLoadFailures.set(hash, failures.length);
  return apiPets.map((apiPet, i) =>
    buildPet(apiPet, i, Object.fromEntries(PET_RESOURCES.map((r, j) => [r, listsByPet[i][j]])))
  );
}

// Never garbage-collected: every pet screen reads them with usePetRecords, a
// cache subscription rather than a query observer, and only the Pets tab's
// usePetRecordsQuery observes them — so mostly nothing would keep them (and an
// invalidation re-reads them only while the Pets tab is mounted). Not
// retried: a failed load says so at once, as it did before it was a query.
// Stale after the app-wide five minutes.
const PET_RECORDS_DEFAULTS = { gcTime: Infinity, retry: false };

// The reminders list: one request. Never garbage-collected (DataContext reads
// it without a query observer) and not retried, as before it was a query —
// set on the query itself, the one way it is fetched.
const NO_REMINDERS = [];
// Stale after five minutes (as the app's other queries): a screen shown on a
// list older than this re-reads it (refreshReminders({ ifStale: true })).
export const REMINDERS_STALE_MS = 5 * 60 * 1000;
// Queued in place of a list to cancel every scheduled notification. One
// module-level object: the scheduler loop compares it by identity across
// renders.
const CANCEL_ALL = { cancel: true };
const REMINDERS_DEFAULTS = { gcTime: Infinity, retry: false, staleTime: REMINDERS_STALE_MS };
const remindersQuery = (queryKey) => ({
  queryKey,
  queryFn: () => get('/reminders'),
  ...REMINDERS_DEFAULTS,
});

// The records query, for the sign-in load and usePetRecordsQuery alike.
export const petRecordsQuery = (queryClient, queryKey) => ({
  queryKey,
  queryFn: () => fetchPetRecords(queryClient, queryKey),
  ...PET_RECORDS_DEFAULTS,
});

// ── Provider ──────────────────────────────────────────────────────────────────

export function DataProvider({ children }) {
  const [state, dispatch] = useReducer(dataReducer, {
    dataLoaded: false, lastSyncedAt: null,
    medDoseDays: {}, medDoseCounts: {},
  });
  const { user, logout } = useAuth();
  // Bridge to React Query while domains migrate off this store: mutations here
  // write or invalidate the matching query so migrated screens follow (see
  // queryKeys.js).
  const queryClient = useQueryClient();

  // ── Pet records ──
  // Every pet with its six sub-resources lives in the React Query cache
  // (petRecordsKeys): fetched by its query (fetchPetRecords — the sign-in
  // load runs it, and usePetRecordsQuery screens re-read it), changed by the
  // mutations. It is never garbage-collected. Screens read it through
  // usePetRecords (hooks/usePetRecords.js), a store subscription that
  // re-renders with each write as it happens, as the reducer did.
  const petRecordsKey = petRecordsKeys.list(user?.id);
  useEffect(() => {
    queryClient.setQueryDefaults(petRecordsKeys.all, PET_RECORDS_DEFAULTS);
  }, [queryClient]);

  // ── Reminders ──
  // The list lives in the React Query cache (remindersKeys): screens read it
  // with useReminders (hooks/useReminders.js); it is read here for the fire
  // tick. refreshReminders fetches it; the listener below schedules it.
  const remindersKey = remindersKeys.list(user?.id);
  const reminders = useQueryCacheData(remindersKey, NO_REMINDERS);
  // The records as they are now — read when a mutation runs, not subscribed
  // to: this provider doesn't re-render on pet writes (screens read them with
  // usePetRecords).
  const currentPets = () => queryClient.getQueryData(petRecordsKey) ?? NO_PETS;
  // Every write applies to the cache's current list, as the reducer applied
  // its actions to the current state — only while the account it was made
  // for is still signed in: a late answer after logout must not bring that
  // account's records back (they would never be collected).
  // A screen's re-read (Pets tab focus, "Try again") may be in flight and
  // predate this change: it is cancelled, the change written, then re-read —
  // the write rule (writeQueryCache) — or its answer would undo the change.
  // The sign-in load and full reloads are left to run, as they always were
  // (cancelling would restart a whole 1 + 6N load; see CLAUDE.md).
  const writePets = (update) => {
    if ((user?.id ?? null) !== session.current.userId) return;
    const key = petRecordsKey;
    const apply = () => queryClient.setQueryData(key, (current) => update(current ?? NO_PETS));
    const rereading = queryClient.isFetching({ queryKey: key, exact: true }) > 0 && petLoadsRunning.current === 0;
    if (!rereading) {
      apply();
      return;
    }
    queryClient.cancelQueries({ queryKey: key, exact: true }).then(() => {
      apply();
      queryClient.invalidateQueries({ queryKey: key, exact: true });
    });
  };
  // One pet's change, applied to that pet as it is in the cache now — not as
  // the screen last rendered it — so changes to one pet at once all land. A
  // pet no longer listed is skipped: the server has already saved the change.
  // Sign-in loads and full reloads running now (see writePets).
  const petLoadsRunning = useRef(0);
  const updatePetRecord = (petId, update) =>
    writePets((list) => list.map((p) => (p.id === petId ? update(p) : p)));
  const dropPet = (petId) => writePets((list) => list.filter((p) => p.id !== petId));

  // The day rolled over while the app stayed open: re-derive every open
  // vaccination's status for the new day, so "due soon" yesterday reads
  // "overdue" today on every screen without a reload.
  const rollVaxStatus = (today) => {
    queryClient.setQueryData(petRecordsKeys.list(session.current.userId), (current) => {
      if (!current) return undefined;
      let changed = false;
      const next = current.map((p) => {
        let petChanged = false;
        const vaccinations = (p.vaccinations || []).map((v) => {
          const status = vaxStatusOn(v.status, v.dueDate, today);
          if (status === v.status) return v;
          petChanged = true;
          return { ...v, status };
        });
        if (!petChanged) return p;
        changed = true;
        return { ...p, vaccinations };
      });
      return changed ? next : undefined;
    });
  };

  // Midnight rollover: statuses were derived for the day the data loaded.
  // Re-derive them when the local day changes — on a timer while the app is
  // open, and when it comes back to the foreground.
  const statusDay = useRef(dayKey());
  useEffect(() => {
    const roll = () => {
      const key = dayKey();
      if (key === statusDay.current) return;
      statusDay.current = key;
      rollVaxStatus(new Date());
    };
    let timer;
    const arm = () => {
      const midnight = new Date();
      midnight.setHours(24, 0, 1, 0);
      timer = setTimeout(() => { roll(); arm(); }, midnight - Date.now());
    };
    arm();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') roll(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, []);

  // When a reminder fires, the server moves a recurring one's next_fire_at
  // forward — refetch shortly after so the lists show the next occurrence
  // instead of dropping it (only one-off reminders leave once fired).
  const reminderTimes = useMemo(
    () => reminders.map((r) => new Date(r.next_fire_at || r.fire_at).getTime()).filter(Number.isFinite),
    [reminders],
  );
  const reminderTick = useTickAt(reminderTimes, REMINDER_REFETCH_DELAY);
  useEffect(() => {
    // The fire also created a delivery: the inbox and the bell re-read too.
    if (reminderTick > 0 && user) { refreshReminders(); invalidateNotifications(); }
    // refreshReminders is recreated each render; the tick is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderTick]);

  // Dose history is persisted from state (after DOSE_LOGGED), but only once
  // hydrateDoseDays has loaded what's stored — never an empty pre-load map.
  const doseHistoryReady = useRef(false);
  useEffect(() => {
    if (!doseHistoryReady.current) return;
    setPref('medDoseDays', state.medDoseDays);
    setPref('medDoseCounts', state.medDoseCounts);
  }, [state.medDoseDays, state.medDoseCounts]);
  // Query hooks' requests end the session the way handleApiError does for
  // the requests here: one cache subscription rather than a call in every
  // hook. A refused refresh token fails every active query at once, so this
  // logs out once per signed-in account, not once per query.
  const session = useRef({ userId: null, logout });
  session.current = { userId: user?.id ?? null, logout };
  const expiredFor = useRef(null);
  const expiredRetryTimer = useRef(null);
  useEffect(() => () => {
    if (expiredRetryTimer.current) clearTimeout(expiredRetryTimer.current);
  }, []);
  // The sign-in load and the query cache can both meet the same expired
  // session (the pet records are a query): one guarded sign-out for both.
  const endExpiredSession = () => {
    const { userId, logout: endSession } = session.current;
    if (!userId || expiredFor.current === userId) return;
    expiredFor.current = userId;
    // A sign-out that failed — or finished with the account still signed in —
    // lets the next expired request try again. (Checked a tick after it
    // settles, once the signed-out user has rendered.)
    const retryLater = () => { if (expiredFor.current === userId) expiredFor.current = null; };
    const retryIfStillSignedIn = () => {
      if (expiredRetryTimer.current) clearTimeout(expiredRetryTimer.current);
      expiredRetryTimer.current = setTimeout(() => {
        expiredRetryTimer.current = null;
        if (session.current.userId === userId) retryLater();
      }, 0);
    };
    try {
      Promise.resolve(endSession()).then(retryIfStillSignedIn, retryLater);
    } catch {
      retryLater();
    }
  };
  useEffect(() => queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action?.type !== 'error') return;
    if (event.action.error?.message !== 'SESSION_EXPIRED') return;
    endExpiredSession();
  }), [queryClient]);

  // Writes a mutation's answer into a query's cache, for every domain:
  // - a fetch already in flight predates the change: it is cancelled, or it
  //   would land afterwards and undo it, and then the query is re-read — the
  //   server already has the change, and what that fetch would have brought
  //   (other people's changes) still arrives;
  // - the list keeps its age (and an invalidation): the answer updates one
  //   item, not the rest, so a stale list still refetches when next shown;
  // - with nothing cached there is nothing to update: the query is re-read;
  // - it never throws: the server already saved the change, so a failed
  //   cache write must not make the mutation report a failure (the query is
  //   re-read instead).
  // `reread: true` re-reads after writing in every case — once.
  // Resolves whether the answer was written.
  const writeQueryCache = async (queryKey, update, { reread = false } = {}) => {
    let written = false;
    let needsReread = true;
    try {
      const before = queryClient.getQueryState(queryKey);
      const wasFetching = before?.fetchStatus === 'fetching';
      await queryClient.cancelQueries({ queryKey, exact: true });
      if (queryClient.getQueryData(queryKey) !== undefined) {
        queryClient.setQueryData(queryKey, update, { updatedAt: before.dataUpdatedAt });
        written = true;
        needsReread = reread || wasFetching;
        if (!needsReread && before.isInvalidated) {
          queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
        }
      }
    } catch (err) {
      console.warn('[data] cache write failed; re-reading', err);
    }
    if (needsReread) queryClient.invalidateQueries({ queryKey, exact: true });
    return written;
  };

  useEffect(() => {
    if (user) {
      loadData();
    } else {
      queryClient.removeQueries({ queryKey: petsKeys.all });
      queryClient.removeQueries({ queryKey: gamificationKeys.all });
      queryClient.removeQueries({ queryKey: subscriptionKeys.all });
      queryClient.removeQueries({ queryKey: communityKeys.all });
      queryClient.removeQueries({ queryKey: invitesKeys.all });
      queryClient.removeQueries({ queryKey: lostPetsKeys.all });
      queryClient.removeQueries({ queryKey: notificationsKeys.all });
      queryClient.removeQueries({ queryKey: vaultKeys.all });
      expiredFor.current = null;
      dispatch({ type: 'SET_DATA_LOADED', payload: false });
      queryClient.removeQueries({ queryKey: petRecordsKeys.all });
      petLoadFailures.clear();
      queryClient.removeQueries({ queryKey: remindersKeys.all });
      // AuthContext cancels them too; this one waits for a schedule still
      // running, which would otherwise put the signed-out account's back.
      if (scheduling.current.running) scheduleNewest(CANCEL_ALL);
      dispatch({ type: 'SET_LAST_SYNCED', payload: null });
      // History stays in AsyncStorage (device-local, med ids are UUIDs) but is
      // cleared from memory so a different account never renders it — and the
      // persist effect is paused first so the empty maps never overwrite it.
      doseHistoryReady.current = false;
      dispatch({ type: 'SET_MED_DOSE_DAYS', payload: {} });
      dispatch({ type: 'SET_MED_DOSE_COUNTS', payload: {} });
    }
  }, [user?.id]);

  // Mutation contract: every add/update/delete/toggle below resolves a truthy
  // value on success (the saved entity, or true) and false on failure. Errors
  // are handled here (session expiry logs out), never thrown, so a screen
  // confirms only what was actually saved. (The medical-vault add/update calls
  // throw instead: their forms show the API's validation messages.)
  //   if (await addWeight(...)) showToast('Weight logged'); else showToast("Couldn't …");
  const handleApiError = (err) => {
    if (err?.message === 'SESSION_EXPIRED') endExpiredSession();
  };

  // Wrapper for mutations that intentionally rethrow (vault, share/care links,
  // invites) so an expired session still signs out cleanly once.
  const withAuthRethrow = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      handleApiError(err);
      throw err;
    }
  };

  // Why the last addVaccination / addMedication / updateMedication failed,
  // when the server said why (a per-pet limit, CHW-245). Those still resolve
  // false; a screen reads this once, for its failure toast.
  const failureNote = useRef(null);
  const noteFailure = (err) => {
    // 422 {"code": "pet_limit_reached"}: err.message is the server's
    // explanation, already in the user's language.
    failureNote.current = err?.status === 422 && err?.code === 'pet_limit_reached' ? err.message : null;
  };
  const takeFailureNote = () => {
    const note = failureNote.current;
    failureNote.current = null;
    return note;
  };

  // Every care completion: analytics + a gamification refetch, so streaks and
  // milestones computed by the nightly job surface without a full reload.
  // It's also a good moment for the rating prompt (services/storeReview) —
  // except an upload, which usually continues straight into the AI read and
  // its review sheet; applying that extraction is the good moment instead.
  const trackCareAction = (actionType) => {
    track('care_action_completed', { action_type: actionType });
    queryClient.invalidateQueries({ queryKey: gamificationKeys.summary(session.current.userId) });
    if (actionType !== 'document_uploaded') noteGoodMoment('care_action');
  };

  // The records query's own fetch (fetchPetRecords), then the dose history
  // hydrated from it. If a screen's hook already started the fetch, this joins
  // it rather than running a second 1 + 6N load; otherwise it runs it.
  // A newer load started meanwhile (a fresh reload cancels this one's fetch)
  // answers for this one: a cancelled fetch may settle with the records it
  // replaced rather than reject — React Query keeps the previous data — so
  // "replaced" is read from which load is newest, not from the error (as
  // refreshReminders does). Carrying on would hydrate from the old records
  // and report a load that never happened. Only for the account still signed
  // in: a reload asked for after logout (an accept answering late) would
  // bring back a removed query, kept for good, and take over the next
  // account's sign-in load as the newest.
  const latestPetsLoad = useRef(null);
  const loadPetRecords = async ({ fresh }) => {
    const loadingFor = petRecordsKey;
    if (hashKey(loadingFor) !== hashKey(petRecordsKeys.list(session.current.userId))) return undefined;
    const run = (async () => {
      let petsWithData;
      let failure = null;
      petLoadsRunning.current += 1;
      try {
        if (fresh) await queryClient.cancelQueries({ queryKey: loadingFor, exact: true });
        petsWithData = await queryClient.fetchQuery({ ...petRecordsQuery(queryClient, loadingFor), staleTime: 0 });
      } catch (err) {
        failure = err;
      } finally {
        petLoadsRunning.current -= 1;
      }
      // Replaced: the newest load's outcome is this one's. (A screen's
      // refetch() doesn't count: React Query hands this fetch its answer.)
      if (latestPetsLoad.current !== run) return latestPetsLoad.current;
      if (failure) {
        // Cancelled with nothing newer: logout removed the query.
        if (isCancelledError(failure)) return;
        throw failure;
      }
      // Signed out (or switched account) while loading: nothing to hydrate.
      if (hashKey(loadingFor) !== hashKey(petRecordsKeys.list(session.current.userId))) return;
      // Hydrating prunes the stored dose history of every med it isn't
      // given, so a pet whose medications never loaded would lose its
      // history for good. Skip it; the next full load hydrates.
      if (!petsWithData.some((p) => p.missing?.includes('medications'))) hydrateDoseDays(petsWithData);

      // A partial load still counts as failed (logged by loadData).
      const failures = takePetLoadFailures(loadingFor);
      if (failures) throw new Error(`${failures} pet request(s) failed`);
    })();
    latestPetsLoad.current = run;
    return run;
  };

  // Each domain loads and dispatches independently, so one failed request
  // only loses that domain — a transient blip on any single endpoint used to
  // discard the entire store (dashboard showed 0 pets until a full reload).
  // `fresh`: a reload after a change the server just made (accepting a shared
  // pet, applying a reading) must not join a records fetch that started before
  // it. The sign-in load joins whatever fetch a screen already started.
  const loadData = async ({ fresh = false } = {}) => {
    const loadingFor = petRecordsKey;
    // Notifications are read through useNotifications.js, but a full reload
    // (sign-in, accepting a shared pet) still re-reads them.
    invalidateNotifications();
    const loaders = [
      () => loadPetRecords({ fresh }),
      () => refreshReminders({ rethrow: true }),
    ];

    const results = await Promise.allSettled(loaders.map((load) => load()));
    // Signed out (or switched account) meanwhile: logout already reset the
    // loaded and synced state; the next account's load sets them.
    if (hashKey(loadingFor) !== hashKey(petRecordsKeys.list(session.current.userId))) return;
    const failed = results.filter((r) => r.status === 'rejected');
    // Log out once, however many loaders hit the expired session — logout()
    // has no in-flight guard, so a per-failure handleApiError would fire it
    // up to once per domain.
    if (failed.some((r) => r.reason?.message === 'SESSION_EXPIRED')) endExpiredSession();
    if (failed.length) {
      console.warn(`[data] ${failed.length}/${loaders.length} domains failed to load; kept previous state for those`);
    }
    // Initial fan-out finished (even with failures) — screens can report TTI.
    dispatch({ type: 'SET_DATA_LOADED', payload: true });
    // Only stamp the sync time when every domain landed — a partial load must
    // not read as "synced" (honest state; every reminders list that lands
    // stamps it too — the schedule listener — so a reminders-only recovery
    // still updates the line).
    if (!failed.length) dispatch({ type: 'SET_LAST_SYNCED', payload: Date.now() });
    // Return whether pets loaded cleanly (callers like Dashboard pull-to-refresh
    // use this to decide whether to show the "Couldn't load your pets" toast).
    return results[0]?.status === 'fulfilled';
  };

  // Merge the persisted dose-day history with each med's server-side
  // last_administered_at, so pre-feature doses and family members' doses at
  // least register their day. Prunes meds that no longer exist. Best-effort:
  // the streak chip is supplementary — it must never break data loading.
  const hydrateDoseDays = async (pets) => {
    try {
      const stored = await getPref('medDoseDays', {});
      const storedCounts = await getPref('medDoseCounts', {});
      const doseDays = {};
      const medIds = [];
      for (const pet of pets) {
        for (const med of pet.medications || []) {
          medIds.push(med.id);
          let days = stored[med.id] || [];
          if (med.lastAdministeredAt) days = addDoseDay(days, med.lastAdministeredAt);
          if (days.length) doseDays[med.id] = days;
        }
      }
      dispatch({ type: 'HYDRATE_DOSES', payload: { stored: { doseDays, doseCounts: storedCounts }, medIds } });
    } catch {
      // Storage unreadable: keep whatever is in state.
    } finally {
      // Persist from here on either way — a failed read must not silently
      // stop every later dose from being saved for the rest of the session.
      doseHistoryReady.current = true;
    }
  };

  // ── Reminders & notifications ──

  // refresh* helpers swallow errors via handleApiError by default; loadData
  // passes { rethrow: true } to own error handling itself (allSettled counts
  // the failure and logs out at most once across all domains).
  // Overlapping refreshes (a vaccination change right after another, or the
  // fire tick) can resolve out of order; only the newest request may land, or
  // a stale list could reschedule a dose that was just marked given. A request
  // already in flight predates whatever asked for this one: it is cancelled
  // (its answer never lands, so never schedules), then this one runs.
  // Callers (saves, the sign-in load) resolve on the list they asked for: a
  // refresh that a newer one cancelled waits for that newer answer — and fails
  // if it does — rather than resolving on nothing. Only for the account still
  // signed in: a refresh asked for after logout fetches nothing (it would
  // bring back a removed list, kept for good, onto the phone).
  // `ifStale` (a screen shown again): re-read only a list that is stale — not
  // while a read is already on its way (the sign-in load, or a re-read: it
  // would be cancelled and restarted on every tab switch), nor before the
  // first load has started. A list that failed to load is re-read.
  const latestRemindersRefresh = useRef(null);
  const refreshReminders = async ({ rethrow = false, ifStale = false } = {}) => {
    const key = remindersKey;
    const signedIn = () => hashKey(key) === hashKey(remindersKeys.list(session.current.userId));
    if (!signedIn()) return;
    if (ifStale) {
      const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
      if (!query || query.state.fetchStatus === 'fetching') return;
      if (query.state.status === 'success' && !query.isStaleByTime(REMINDERS_STALE_MS)) return;
    }
    const run = (async () => {
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      if (!signedIn()) return;
      await queryClient.fetchQuery({ ...remindersQuery(key), staleTime: 0 });
    })();
    latestRemindersRefresh.current = run;
    try {
      // Replaced by a newer refresh: its answer (or failure) is this one's,
      // however many times it is replaced in turn. (A cancelled request may
      // settle with the list it replaced rather than reject — React Query
      // keeps the previous data — so "replaced" is read from which refresh is
      // newest, not from the error.)
      for (let current = run; ;) {
        let failure = null;
        try {
          // eslint-disable-next-line no-await-in-loop
          await current;
        } catch (err) {
          if (!isCancelledError(err)) failure = err;
        }
        if (latestRemindersRefresh.current === current || !signedIn()) {
          if (failure) throw failure;
          return true;
        }
        current = latestRemindersRefresh.current;
      }
    } catch (err) {
      if (rethrow) throw err;
      handleApiError(err);
      // Return null on SESSION_EXPIRED (logout already triggered) so callers
      // don't also flash a generic refresh-failed toast while signing out.
      return err?.message === 'SESSION_EXPIRED' ? null : false;
    }
  };

  // Every new reminders list — whichever refresh fetched it — is this device's
  // notification schedule and the "last synced" moment: one place does both.
  // A cancelled request's answer never lands here, and logout's removal of the
  // list cancels its request, so a late answer for a signed-out account never
  // reaches the phone either (remindersCache.test.js).
  // Scheduling cancels every notification, then schedules the list, one await
  // at a time: two lists landing close together must not interleave (the
  // older one's entries would outlive the newer list's cancel — a dose just
  // marked given would still fire). One schedule runs at a time; lists that
  // land meanwhile wait, and only the newest of them is scheduled.
  // Cancelling (care reminders off, sign-out) goes through the same queue: a
  // schedule already running would otherwise put the notifications back.
  const scheduling = useRef({ running: false, next: undefined });
  const scheduleNewest = (list) => {
    const s = scheduling.current;
    s.next = list;
    if (s.running) return;
    s.running = true;
    (async () => {
      while (s.next !== undefined) {
        const newest = s.next;
        s.next = undefined;
        try {
          // eslint-disable-next-line no-await-in-loop
          await (newest === CANCEL_ALL ? cancelAllLocalReminders() : scheduleLocalReminders(newest));
        } catch {
          // Best-effort, as before: the next list schedules again.
        }
      }
      s.running = false;
    })();
  };
  // The current list, scheduled through the same one-at-a-time scheduler —
  // for a permission grant or the care-reminders toggle turned back on. With
  // no list yet (it never loaded), there is nothing to schedule: scheduling
  // an empty one would cancel what the phone already has.
  const rescheduleReminders = () => {
    const list = queryClient.getQueryData(remindersKey);
    if (list !== undefined) scheduleNewest(list);
  };
  // Care reminders turned off: cancel, after any schedule already running.
  const cancelReminderNotifications = () => scheduleNewest(CANCEL_ALL);
  useEffect(() => queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action?.type !== 'success') return;
    if (event.query.queryKey[0] !== remindersKeys.all[0]) return;
    // A local write (setQueryData) changes the schedule but isn't a sync.
    if (!event.action.manual) dispatch({ type: 'SET_LAST_SYNCED', payload: Date.now() });
    scheduleNewest(event.query.state.data);
  }), [queryClient]);

  // The notification list is read through useNotifications.js.
  const invalidateNotifications = () => {
    queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
  };
  // Actions write the server's answer into it straight away, rather than
  // waiting for a re-read (and its retries on a flaky link). The unread count
  // is the server's own rule: undismissed deliveries in the list, unread.
  const updateNotifications = (update) =>
    writeQueryCache(notificationsKeys.list(user?.id), (data) => {
      const notifications = update(data.notifications || []);
      return { ...data, notifications, unread_count: notifications.filter((n) => !n.read_at).length };
    });
  const replaceNotification = (delivery) =>
    updateNotifications((list) => list.map((n) => (n.id === delivery.id ? delivery : n)));

  const addReminder = async (payload) => {
    try {
      await post('/reminders', payload);
      await refreshReminders();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const updateReminder = async (id, updates) => {
    try {
      await patch(`/reminders/${id}`, updates);
      await refreshReminders();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const deleteReminder = async (id) => {
    try {
      await del(`/reminders/${id}`);
      await refreshReminders();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const markNotificationRead = async (id) => {
    try {
      const delivery = await post(`/notifications/${id}/read`);
      await replaceNotification(delivery);
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const snoozeNotification = async (id, minutes = 60) => {
    try {
      const delivery = await post(`/notifications/${id}/snooze`, { minutes });
      await Promise.all([replaceNotification(delivery), refreshReminders()]);
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const dismissNotification = async (id) => {
    try {
      await post(`/notifications/${id}/dismiss`);
      await updateNotifications((list) => list.filter((n) => n.id !== id));
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  // ── Pet CRUD ──

  const addPet = async (petData) => {
    try {
      const apiPet = await post('/pets', {
        name: petData.name,
        type: petData.type || 'dog',
        breed: petData.breed || null,
        age: petData.age ? parseDecimal(petData.age) : null,
        birthday: petData.birthday || null,
        adopted_on: petData.adoptedOn || null,
        weight: petData.weight ? parseDecimal(petData.weight) : null,
        weight_unit: petData.weightUnit || 'kg',
        gender: petData.gender || null,
        microchipped: petData.microchipped || false,
        color: petData.color || PET_BGS[currentPets().length % PET_BGS.length],
        avatar_url: petData.avatarUrl || null,
      });
      const index = currentPets().length;
      const newPet = toPet(apiPet, { index });
      writePets((list) => [...list, newPet]);
      track('pet_added', { type: newPet.type, pet_count: index + 1 });
      // Creating a pet with a weight seeds a server-side log — reflect it.
      if (petData.weight) refreshPetWeights(newPet.id);
      return newPet;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const updatePet = async (petId, updates) => {
    try {
      const apiUpdate = {};
      if (updates.name !== undefined)        apiUpdate.name = updates.name;
      if (updates.type !== undefined)        apiUpdate.type = updates.type;
      if (updates.breed !== undefined)       apiUpdate.breed = updates.breed;
      if (updates.age !== undefined)         apiUpdate.age = updates.age ? parseDecimal(updates.age) : null;
      if (updates.birthday !== undefined)    apiUpdate.birthday = updates.birthday || null;
      if (updates.adoptedOn !== undefined)   apiUpdate.adopted_on = updates.adoptedOn || null;
      if (updates.weight !== undefined)      apiUpdate.weight = updates.weight ? parseDecimal(updates.weight) : null;
      if (updates.weightUnit !== undefined)  apiUpdate.weight_unit = updates.weightUnit;
      if (updates.gender !== undefined)      apiUpdate.gender = updates.gender;
      if (updates.microchipped !== undefined) apiUpdate.microchipped = updates.microchipped;
      if (updates.color !== undefined)       apiUpdate.color = updates.color;
      if (updates.avatarUrl !== undefined)   apiUpdate.avatar_url = updates.avatarUrl || null;

      if (Object.keys(apiUpdate).length > 0) {
        const updated = await patch(`/pets/${petId}`, apiUpdate);
        updatePetRecord(petId, (existing) => ({
          ...existing,
          ...toPet(updated),
          color: updated.color || existing.color,
          // Keep all six already-mapped client sub-resources directly rather
          // than round-tripping client objects back through API mappers.
          vaccinations: existing.vaccinations || [],
          activities: existing.activities || [],
          favoriteFoods: existing.favoriteFoods || [],
          medications: existing.medications || [],
          weights: existing.weights || [],
          expenses: existing.expenses || [],
        }));
        // A weight edit creates a server-side log; refetch so the tracker stays in sync.
        if (updates.weight !== undefined) refreshPetWeights(petId);
      }
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const deletePet = async (petId) => {
    try {
      await del(`/pets/${petId}`);
      dropPet(petId);
      // Its medical records must not outlive it in memory.
      queryClient.removeQueries({ queryKey: vaultKeys.pet(user?.id, petId) });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Vaccination ──

  // Shared tail of every vaccination mutation: apply the change to the pet's
  // records (skipped if the pet isn't listed, e.g. mid-reload — the reload
  // brings it).
  const applyVaxChange = (petId, mutate) => {
    updatePetRecord(petId, (pet) => ({ ...pet, vaccinations: mutate(pet.vaccinations || []) }));
    // The server creates/removes the vaccination's due-date reminder: refetch
    // so Health and Reminders match and this device's local notifications are
    // rescheduled (a dose marked given must not still notify).
    refreshReminders();
  };

  const addVaccination = async (petId, vaccination) => {
    try {
      const apiVax = await post(`/pets/${petId}/vaccinations`, {
        name: vaccination.name,
        due_date: parseToISO(vaccination.dueDate),
        notes: vaccination.notes || null,
      });
      const newVax = toVax(apiVax);
      applyVaxChange(petId, (vaxes) => [...vaxes, newVax]);
      return newVax;
    } catch (err) {
      handleApiError(err);
      noteFailure(err);
      return false;
    }
  };

  const markVaccinationComplete = async (petId, vaccinationId) => {
    try {
      const apiVax = await patch(`/pets/${petId}/vaccinations/${vaccinationId}/complete`, {});
      const updated = toVax(apiVax);
      applyVaxChange(petId, (vaxes) => vaxes.map((v) => (v.id === vaccinationId ? updated : v)));
      trackCareAction('vaccination_done');
      return true;
    } catch (err) {
      handleApiError(err);
      // Callers celebrate only a saved completion; false means nothing changed.
      return false;
    }
  };

  const rescheduleVaccination = async (petId, vaccinationId, updates) => {
    try {
      const payload = {};
      if (updates?.dueDate !== undefined) payload.due_date = parseToISO(updates.dueDate);
      if (updates?.name !== undefined) payload.name = updates.name;
      if (updates?.notes !== undefined) payload.notes = updates.notes || null;
      const apiVax = await patch(`/pets/${petId}/vaccinations/${vaccinationId}`, payload);
      const updated = toVax(apiVax);
      applyVaxChange(petId, (vaxes) => vaxes.map((v) => (v.id === vaccinationId ? updated : v)));
      return updated;
    } catch (err) {
      handleApiError(err);
      noteFailure(err);
      return false;
    }
  };

  const deleteVaccination = async (petId, vaccinationId) => {
    try {
      await del(`/pets/${petId}/vaccinations/${vaccinationId}`);
      applyVaxChange(petId, (vaxes) => vaxes.filter((v) => v.id !== vaccinationId));
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Favorite Foods ──

  const addFavoriteFood = async (petId, foodName) => {
    try {
      const apiFood = await post(`/pets/${petId}/foods`, { name: foodName });
      const newFood = toFood(apiFood);
      updatePetRecord(petId, (pet) => ({ ...pet, favoriteFoods: [...pet.favoriteFoods, newFood] }));
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const removeFavoriteFood = async (petId, foodId) => {
    try {
      await del(`/pets/${petId}/foods/${foodId}`);
      updatePetRecord(petId, (pet) => ({ ...pet, favoriteFoods: pet.favoriteFoods.filter((f) => f.id !== foodId) }));
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Activities ──

  const addActivity = async (petId, activity) => {
    try {
      const apiAct = await post(`/pets/${petId}/activities`, {
        name: activity.name,
        duration: activity.duration?.toString(),
        time_of_day: activity.timeOfDay,
        icon: activity.icon,
      });
      const newAct = toAct(apiAct);
      updatePetRecord(petId, (pet) => ({ ...pet, activities: [...pet.activities, newAct] }));
      trackCareAction('activity_added');
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Weight history ──

  const refreshPetWeights = async (petId) => {
    try {
      const apiWeights = await get(`/pets/${petId}/weights`);
      const weights = apiWeights.map(toWeight);
      const latest = weights.length ? weights[weights.length - 1] : null;
      updatePetRecord(petId, (pet) => ({
        ...pet,
        weights,
        ...(latest ? { weight: String(latest.weight), weightUnit: latest.unit } : {}),
      }));
    } catch (err) {
      handleApiError(err);
    }
  };

  const addWeight = async (petId, entry) => {
    try {
      const apiW = await post(`/pets/${petId}/weights`, {
        weight: parseDecimal(entry.weight),
        logged_at: entry.loggedAt || undefined,
      });
      const newW = toWeight(apiW);
      updatePetRecord(petId, (pet) => {
        const weights = [...(pet.weights || []), newW].sort((a, b) => (a.loggedAt || '').localeCompare(b.loggedAt || ''));
        const latest = weights[weights.length - 1];
        return { ...pet, weights, weight: String(latest.weight), weightUnit: latest.unit };
      });
      trackCareAction('weight_logged');
      return newW;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const deleteWeight = async (petId, weightId) => {
    try {
      await del(`/pets/${petId}/weights/${weightId}`);
      updatePetRecord(petId, (pet) => {
        const weights = (pet.weights || []).filter((w) => w.id !== weightId);
        const latest = weights.length ? weights[weights.length - 1] : null;
        return {
          ...pet,
          weights,
          weight: latest ? String(latest.weight) : null,
          weightUnit: latest ? latest.unit : pet.weightUnit,
        };
      });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Expenses ──

  const addExpense = async (petId, entry) => {
    try {
      const apiE = await post(`/pets/${petId}/expenses`, {
        category: entry.category || 'other',
        amount: parseDecimal(entry.amount),
        incurred_on: entry.incurredOn || undefined,
        notes: entry.notes || undefined,
      });
      const newE = toExpense(apiE);
      updatePetRecord(petId, (pet) => ({ ...pet, expenses: [newE, ...(pet.expenses || [])] }));
      trackCareAction('expense_added');
      return newE;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const deleteExpense = async (petId, expenseId) => {
    try {
      await del(`/pets/${petId}/expenses/${expenseId}`);
      updatePetRecord(petId, (pet) => ({ ...pet, expenses: (pet.expenses || []).filter((e) => e.id !== expenseId) }));
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // ── Medications ──

  const addMedication = async (petId, med) => {
    try {
      const apiMed = await post(`/pets/${petId}/medications`, {
        name: med.name,
        dosage: med.dosage || null,
        frequency: med.frequency || 'daily',
        times: med.times && med.times.length ? med.times : ['09:00'],
        notes: med.notes || null,
      });
      const newMed = toMed(apiMed);
      updatePetRecord(petId, (pet) => ({ ...pet, medications: [...(pet.medications || []), newMed] }));
      refreshReminders(); // a medication schedules dose reminders
      return newMed;
    } catch (err) {
      handleApiError(err);
      noteFailure(err);
      return false;
    }
  };

  const updateMedication = async (petId, medId, updates) => {
    try {
      const apiMed = await patch(`/pets/${petId}/medications/${medId}`, updates);
      const updated = toMed(apiMed);
      updatePetRecord(petId, (pet) => ({ ...pet, medications: (pet.medications || []).map((m) => (m.id === medId ? updated : m)) }));
      refreshReminders();
      return true;
    } catch (err) {
      handleApiError(err);
      noteFailure(err);
      return false;
    }
  };

  const deleteMedication = async (petId, medId) => {
    try {
      await del(`/pets/${petId}/medications/${medId}`);
      updatePetRecord(petId, (pet) => ({ ...pet, medications: (pet.medications || []).filter((m) => m.id !== medId) }));
      refreshReminders();
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const logMedicationDose = async (petId, medId) => {
    try {
      const log = await post(`/pets/${petId}/medications/${medId}/log`, {});
      // The reducer extends the device-local streak history and today's dose
      // count with the server's timestamp for the dose (falling back to now);
      // the persist effect above saves both.
      const at = log?.administered_at || new Date().toISOString();
      writePets((list) => list.map((p) => (p.id !== petId ? p : {
        ...p,
        medications: (p.medications || []).map((m) => (m.id === medId ? { ...m, lastAdministeredAt: at } : m)),
      })));
      dispatch({ type: 'DOSE_LOGGED', payload: { medId, at } });
      trackCareAction('dose_logged');
      return true;
    } catch (err) {
      handleApiError(err);
      // Callers celebrate only a saved dose; false means nothing was logged.
      return false;
    }
  };

  // ── Lost pets ──

  // A lost-pet report is broadcast as a feed post (useFeedQuery), and an
  // admin's removal takes one out: re-read the feed. Not awaited by the
  // lost-pet mutations — they confirm against the lost-pet lists only.
  const invalidateFeed = () => {
    queryClient.invalidateQueries({ queryKey: communityKeys.feed(user?.id) });
  };

  // The board and my reports are read through useLostPets.js. Invalidating
  // cancels a fetch already in flight (it predates the change) and resolves
  // once the lists on screen are re-read, so a screen confirms against them.
  const refreshLostPets = () => queryClient.invalidateQueries({ queryKey: lostPetsKeys.all });

  const reportPetLost = async (petId, details) => {
    try {
      // Blank fields are left out: reporting a pet already on the board
      // updates its report, and a blank form must not erase its details
      // (the server clears a field only on an explicit null).
      const fields = {
        last_seen_location: details.lastSeenLocation?.trim(),
        description: details.description?.trim(),
        contact_phone: details.contactPhone?.trim(),
      };
      await post(`/pets/${petId}/lost-report`, Object.fromEntries(Object.entries(fields).filter(([, v]) => v)));
      // Refresh the board/reports and the feed (the broadcast post) — not all pets.
      invalidateFeed();
      await refreshLostPets();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const resolveLostPet = async (reportId, note) => {
    try {
      await patch(`/lost-pets/${reportId}/resolve`, { resolution_note: note || null });
      invalidateFeed();
      await refreshLostPets();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  // ── Sharing (co-owners) ──

  // Invitations addressed to me are read through useInvitesQuery; accepting
  // or declining one drops it from that cache.
  const dropInvite = (inviteId, options) =>
    writeQueryCache(invitesKeys.list(user?.id), (invites) => invites.filter((i) => i.id !== inviteId), options);

  // Owner-side: the roster (owner + members + pending invites) for one pet.
  const getPetShare = async (petId) => {
    try {
      return await get(`/pets/${petId}/members`);
    } catch (err) {
      handleApiError(err);
      return null;
    }
  };

  const invitePetMember = withAuthRethrow(async (petId, email) => {
    // Surface validation errors (already a member, etc.) to the caller.
    return post(`/pets/${petId}/invites`, { email });
  });

  const cancelPetInvite = async (petId, inviteId) => {
    try {
      await del(`/pets/${petId}/invites/${inviteId}`);
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const removePetMember = async (petId, userId) => {
    try {
      await del(`/pets/${petId}/members/${userId}`);
      // Which lost reports are whose follows who shares the pet.
      refreshLostPets();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  // Member-side: leave a pet I was shared into → drop it from my list.
  const leavePet = async (petId) => {
    try {
      await post(`/pets/${petId}/leave`);
      dropPet(petId);
      // Its medical records are no longer mine to hold.
      queryClient.removeQueries({ queryKey: vaultKeys.pet(user?.id, petId) });
      refreshLostPets();
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const acceptInvite = async (inviteId) => {
    try {
      await post(`/invites/${inviteId}/accept`);
      // Drop the resolved invite and re-read the list right away, then reload
      // so the shared pet (and its sub-resources) appear.
      await dropInvite(inviteId, { reread: true });
      // The shared pet may already be on the board: it is mine now too.
      refreshLostPets();
      await loadData({ fresh: true });
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const declineInvite = async (inviteId) => {
    try {
      await post(`/invites/${inviteId}/decline`);
      await dropInvite(inviteId);
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  // ── Medical records vault ──

  // The vault is read through useVaultQuery (useVault.js), which holds the
  // server's lists as they came. A saved row goes straight into its list, in
  // the server's order — clinics by name, visits and documents newest first —
  // so the list (and the clinic chips of the next sheet) shows it as the
  // sheet closes, with no re-read. Deletes take just that row out.
  const vaultKey = (petId) => vaultKeys.pet(user?.id, petId);
  const invalidateVault = (petId) => {
    queryClient.invalidateQueries({ queryKey: vaultKey(petId) });
  };
  const VAULT_ORDER = {
    clinics: (a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }),
    appointments: (a, b) => new Date(b.scheduled_at) - new Date(a.scheduled_at),
    documents: (a, b) => new Date(b.created_at) - new Date(a.created_at),
  };
  const saveToVault = (petId, list, row) =>
    writeQueryCache(vaultKey(petId), (vault) => ({
      ...vault,
      [list]: [...vault[list].filter((x) => x.id !== row.id), row].sort(VAULT_ORDER[list]),
    }));
  const dropFromVault = (petId, list, id) =>
    writeQueryCache(vaultKey(petId), (vault) => ({ ...vault, [list]: vault[list].filter((x) => x.id !== id) }));

  const addClinic = withAuthRethrow(async (petId, data) => {
    const c = await post(`/pets/${petId}/clinics`, data);
    await saveToVault(petId, 'clinics', c);
    return toClinic(c);
  });
  // The server unlinks the clinic's visits and documents (clinic_id is set
  // null on delete): so does the cache, or visits would keep its name.
  const deleteClinic = async (petId, id) => {
    try {
      await del(`/pets/${petId}/clinics/${id}`);
      await writeQueryCache(vaultKey(petId), (vault) => ({
        ...vault,
        clinics: vault.clinics.filter((x) => x.id !== id),
        appointments: vault.appointments.map((a) => (a.clinic_id === id ? { ...a, clinic_id: null, clinic_name: null } : a)),
        documents: vault.documents.map((d) => (d.clinic_id === id ? { ...d, clinic_id: null } : d)),
      }));
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  const addAppointment = withAuthRethrow(async (petId, data) => {
    const a = await post(`/pets/${petId}/appointments`, data);
    await saveToVault(petId, 'appointments', a);
    return toAppointment(a);
  });
  const deleteAppointment = async (petId, id) => {
    try {
      await del(`/pets/${petId}/appointments/${id}`);
      // The server unlinks the visit's documents (appointment_id set null).
      await writeQueryCache(vaultKey(petId), (vault) => ({
        ...vault,
        appointments: vault.appointments.filter((x) => x.id !== id),
        documents: vault.documents.map((d) => (d.appointment_id === id ? { ...d, appointment_id: null } : d)),
      }));
      return true;
    } catch (err) { handleApiError(err); return false; }
  };

  // file = { uri, name }; fields = { title, category, appointment_id?, clinic_id? }
  const addDocument = withAuthRethrow(async (petId, file, fields) => {
    const d = await uploadDocument(petId, file, fields);
    trackCareAction('document_uploaded');
    await saveToVault(petId, 'documents', d);
    return toDocument(d);
  });
  const deleteDocument = async (petId, id) => {
    try {
      await del(`/pets/${petId}/documents/${id}`);
      await dropFromVault(petId, 'documents', id);
      return true;
    } catch (err) { handleApiError(err); return false; }
  };
  // Mint a short-lived signed URL to view a document (files aren't public).
  const getDocumentUrl = async (petId, id) => {
    try {
      const { url } = await get(`/pets/${petId}/documents/${id}/url`);
      return url;
    } catch (err) { handleApiError(err); return null; }
  };

  // ── AI document intake ──
  // Read a document with the AI and store structured suggestions on it.
  // Throws on failure so the screen can show why (timeout, unsupported type…).
  const extractDocument = withAuthRethrow(async (petId, id) => {
    const d = await post(`/pets/${petId}/documents/${id}/extract`, undefined, {
      timeoutMs: EXTRACTION_TIMEOUT_MS,
    });
    track('document_extracted', { category: d.category });
    // The reading may also have changed the document's title or category.
    await writeQueryCache(vaultKey(petId), (vault) => ({
      ...vault,
      documents: vault.documents.map((x) => (x.id === d.id ? d : x)),
    }));
    return toDocument(d);
  });
  // Apply the user's reviewed subset. The created records live in global pet
  // state (vaccinations, meds, weight…), so reload it in the background.
  const applyExtraction = withAuthRethrow(async (petId, id, payload) => {
    const result = await post(`/pets/${petId}/documents/${id}/apply`, payload);
    // Counts only — never the record content itself.
    track('extraction_applied', {
      vaccinations: result.vaccinations?.length || 0,
      medications: result.medications?.length || 0,
      weight: !!result.weight,
      expense: !!result.expense,
    });
    noteGoodMoment('extraction_applied');
    // Applying can create a clinic and link the document to it, besides
    // marking the document applied: re-read the vault. The new records live
    // in pet state.
    invalidateVault(petId);
    loadData({ fresh: true });
    return result;
  });

  // ── Vet share links ──
  // Mint a read-only web link to the pet's medical summary. Throws so the
  // screen can surface failures. Returns { url, expires_at }.
  const createShareLink = withAuthRethrow(async (petId, expiresIn = '24h') => {
    const result = await post(`/pets/${petId}/share-link`, { expires_in: expiresIn });
    track('share_link_created', { expires_in: expiresIn });
    return result;
  });
  // Revoke every outstanding link by rotating the pet's share token.
  const revokeShareLinks = withAuthRethrow(async (petId) => { await del(`/pets/${petId}/share-link`); });

  // ── Caretaker mode ──
  // Owner-authored sitter handoff notes + a time-limited caretaker link.
  const getCareProfile = withAuthRethrow(async (petId) => get(`/pets/${petId}/care`));
  const saveCareProfile = withAuthRethrow(async (petId, data) => put(`/pets/${petId}/care`, data));
  const createCareLink = withAuthRethrow(async (petId, expiresIn = '7d') => {
    const result = await post(`/pets/${petId}/care-link`, { expires_in: expiresIn });
    track('care_link_created', { expires_in: expiresIn });
    return result;
  });
  const revokeCareLinks = withAuthRethrow(async (petId) => { await del(`/pets/${petId}/care-link`); });

  // ── Community ──

  // Post answers are written into the feed cache (useFeedQuery), which holds
  // the server's posts as they came.
  const updateFeed = (update) => writeQueryCache(communityKeys.feed(user?.id), update);
  const replacePost = (apiPost) =>
    updateFeed((posts) => posts.map((p) => (p.id === apiPost.id ? apiPost : p)));
  const countComment = (postId, delta) =>
    updateFeed((posts) => posts.map((p) => (p.id === postId
      ? { ...p, comment_count: Math.max(0, (p.comment_count ?? 0) + delta) }
      : p)));

  const addPost = async (content, imageUrl) => {
    try {
      const apiPost = await post('/community/posts', { content, image_url: imageUrl || null });
      // A re-read that landed meanwhile may already list it.
      await updateFeed((posts) => [apiPost, ...posts.filter((p) => p.id !== apiPost.id)]);
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const toggleGroupMembership = async (groupId) => {
    try {
      const apiGroup = await post(`/community/groups/${groupId}/join`);
      const updated = toGroup(apiGroup);
      // The answer is in the language that was saved when the join went out,
      // so it replaces the group in that language's list (re-read instead if
      // it had nothing to update yet). Every other list of this account
      // predates the change — another language, including one switched to
      // while the join was in flight: the one on screen refetches, the rest
      // go stale.
      const locale = user?.locale ?? null;
      await writeQueryCache(communityKeys.groups(user?.id, locale),
        (groups) => groups.map((g) => (g.id === updated.id ? updated : g)));
      queryClient.invalidateQueries({
        queryKey: communityKeys.groupsFor(user?.id),
        predicate: (q) => q.queryKey[3] !== locale,
      });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const togglePaw = async (postId) => {
    try {
      const apiPost = await post(`/community/posts/${postId}/paw`);
      await replacePost(apiPost);
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // Flag a post for moderation (idempotent server-side). The API returns the
  // post with `reported_by_me` set, which keeps the feed's collapsed state in
  // sync; a feed refresh persists it via the same flag.
  const reportPost = async (postId) => {
    try {
      const apiPost = await post(`/community/posts/${postId}/report`);
      await replacePost(apiPost);
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // Undo my report ("Undo" on the hidden card) and restore the post.
  const unreportPost = async (postId) => {
    try {
      const apiPost = await del(`/community/posts/${postId}/report`);
      await replacePost(apiPost);
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  // null on failure, never [] — an empty list would read as "no comments".
  const getComments = async (postId) => {
    try {
      return await get(`/community/posts/${postId}/comments`);
    } catch (err) {
      handleApiError(err);
      return null;
    }
  };

  const addComment = async (postId, content) => {
    try {
      const apiComment = await post(`/community/posts/${postId}/comments`, { content });
      await countComment(postId, 1);
      return apiComment;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const deleteComment = async (postId, commentId) => {
    try {
      await del(`/community/posts/${postId}/comments/${commentId}`);
      await countComment(postId, -1);
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const reloadData = () => loadData({ fresh: true });

  // Stable action dispatchers backed by a ref so consumers never re-render
  // when internal provider subscriptions (e.g. reminders fire tick) update,
  // while every call always executes against the latest render's closure.
  const actionsRef = useRef(null);
  actionsRef.current = {
    reloadData,
    rescheduleReminders,
    cancelReminderNotifications,
    addPet,
    updatePet,
    deletePet,
    addVaccination,
    takeFailureNote,
    markVaccinationComplete,
    rescheduleVaccination,
    deleteVaccination,
    addFavoriteFood,
    removeFavoriteFood,
    addActivity,
    addWeight,
    deleteWeight,
    addExpense,
    deleteExpense,
    addMedication,
    updateMedication,
    deleteMedication,
    logMedicationDose,
    reportPetLost,
    invalidateFeed,
    resolveLostPet,
    getPetShare,
    invitePetMember,
    cancelPetInvite,
    removePetMember,
    leavePet,
    acceptInvite,
    declineInvite,
    addClinic,
    deleteClinic,
    addAppointment,
    deleteAppointment,
    addDocument,
    deleteDocument,
    getDocumentUrl,
    extractDocument,
    applyExtraction,
    createShareLink,
    revokeShareLinks,
    getCareProfile,
    saveCareProfile,
    createCareLink,
    revokeCareLinks,
    addPost,
    togglePaw,
    reportPost,
    unreportPost,
    getComments,
    addComment,
    deleteComment,
    toggleGroupMembership,
    refreshReminders,
    addReminder,
    updateReminder,
    deleteReminder,
    markNotificationRead,
    snoozeNotification,
    dismissNotification,
  };

  const stableActions = useMemo(
    () => Object.fromEntries(
      Object.keys(actionsRef.current).map((key) => [key, (...args) => actionsRef.current[key](...args)])
    ),
    [],
  );

  const contextValue = useMemo(() => ({
    dataLoaded: state.dataLoaded,
    lastSyncedAt: state.lastSyncedAt,
    medDoseDays: state.medDoseDays,
    medDoseCounts: state.medDoseCounts,
    ...stableActions,
  }), [state.dataLoaded, state.lastSyncedAt, state.medDoseDays, state.medDoseCounts, stableActions]);

  return (
    <DataContext.Provider value={contextValue}>
      {children}
    </DataContext.Provider>
  );
}

export const useData = () => {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used within DataProvider');
  return ctx;
};
