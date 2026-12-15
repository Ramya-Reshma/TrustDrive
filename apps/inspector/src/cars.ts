/**
 * Cars the inspector adds. A car is written to the phone first; its photos are uploaded one by one and only then is the
 * car sent, so it works on a weak network. The id is made on the phone, so a repeated send never adds a car twice.
 */
import * as FileSystem from 'expo-file-system/legacy';
import { api, ApiError } from './api';
import { db, getMeta, setMeta, uuid } from './store';

db.execSync(`
  CREATE TABLE IF NOT EXISTS cars (id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'draft', error TEXT, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS car_photos (
    id TEXT PRIMARY KEY,
    car_id TEXT NOT NULL,
    file_uri TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    uploaded INTEGER NOT NULL DEFAULT 0
  );
`);

export type Condition = 'ok' | 'minor' | 'major';
/** Everything the form needs; kept on the phone so it opens without a network. Mirrors IntakeFormView in packages/contracts. */
export interface CarForm {
  cities: { slug: string; name: string }[];
  makes: { name: string; models: { id: string; name: string }[] }[];
  fuels: string[];
  transmissions: string[];
  questions: { code: string; label: string }[];
  shots: { code: string; label: string; required: boolean }[];
}
/** A car the office has. Mirrors IntakeCarView in packages/contracts. */
export interface SentCar {
  id: string;
  status: 'submitted' | 'sent_back' | 'approved' | 'rejected';
  registration: string;
  title: string;
  model_id: string;
  mfg_year: number;
  km: number;
  fuel: string;
  transmission: string;
  city_slug: string;
  condition: Record<string, Condition>;
  notes: string | null;
  price_idea_paise: number | null;
  office_note: string | null;
  photos: { shot_code: string; media_id: string }[];
  submitted_at: string;
  version: number;
}
export interface CarData {
  id: string;
  /** Set when answering a car the office sent back. */
  version: number | null;
  registration: string;
  make: string;
  modelId: string;
  year: string;
  km: string;
  fuel: string;
  transmission: string;
  city: string;
  condition: Record<string, Condition>;
  notes: string;
  price: string;
  location: { lat: number; lng: number } | null;
  /** `uri` is empty for a photo that only the server has. */
  photos: Record<string, { mediaId: string; capturedAt: string; uri: string }>;
}
export interface LocalCar {
  data: CarData;
  /** draft: being filled in. queued: the inspector pressed Send; it goes as soon as there is a network. */
  state: 'draft' | 'queued';
  /** Why the office did not accept it. */
  error: string | null;
}

const parse = <T>(raw: string | null, empty: T): T => (raw ? (JSON.parse(raw) as T) : empty);
export const carForm = () => parse<CarForm | null>(getMeta('car_form'), null);
export const sentCars = () => parse<SentCar[]>(getMeta('sent_cars'), []);

type Row = { data: string; state: 'draft' | 'queued'; error: string | null };
const fromRow = (r: Row): LocalCar => ({ data: JSON.parse(r.data) as CarData, state: r.state, error: r.error });
export const localCars = () => db.getAllSync<Row>('SELECT data, state, error FROM cars ORDER BY updated_at DESC').map(fromRow);
export function localCar(id: string): LocalCar | null {
  const r = db.getFirstSync<Row>('SELECT data, state, error FROM cars WHERE id = ?', [id]);
  return r ? fromRow(r) : null;
}
export function saveCar(data: CarData, state: LocalCar['state'] = 'draft', error: string | null = null) {
  db.runSync(
    'INSERT INTO cars (id, data, state, error, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, state = excluded.state, error = excluded.error, updated_at = excluded.updated_at',
    [data.id, JSON.stringify(data), state, error, Date.now()],
  );
}

export function newCar(): CarData {
  const form = carForm();
  return {
    id: uuid(),
    version: null,
    registration: '',
    make: '',
    modelId: '',
    year: '',
    km: '',
    fuel: '',
    transmission: '',
    city: form?.cities.length === 1 ? form.cities[0]!.slug : (getMeta('last_city') ?? ''),
    condition: {},
    notes: '',
    price: '',
    location: null,
    photos: {},
  };
}

/** Opens a car the office sent back, with everything already filled in. */
export function answerCar(c: SentCar): CarData {
  const existing = localCar(c.id);
  if (existing && existing.data.version === c.version) return existing.data;
  const make = carForm()?.makes.find((m) => m.models.some((x) => x.id === c.model_id));
  return {
    id: c.id,
    version: c.version,
    registration: c.registration,
    make: make?.name ?? '',
    modelId: c.model_id,
    year: String(c.mfg_year),
    km: String(c.km),
    fuel: c.fuel,
    transmission: c.transmission,
    city: c.city_slug,
    condition: c.condition,
    notes: c.notes ?? '',
    price: c.price_idea_paise ? String(c.price_idea_paise / 100) : '',
    location: null,
    photos: Object.fromEntries(c.photos.map((p) => [p.shot_code, { mediaId: p.media_id, capturedAt: c.submitted_at, uri: '' }])),
  };
}

// Same patterns as isValidRegistration in packages/domain (this app is installed on its own).
const REGISTRATION = /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/;

/** What is still missing, in the order of the form. The server checks everything again. */
export function missingIn(c: CarData, form: CarForm): string[] {
  const year = Number(c.year);
  const out: string[] = [];
  if (!REGISTRATION.test(c.registration.toUpperCase().replace(/[^A-Z0-9]/g, ''))) out.push('Registration number');
  if (!c.modelId) out.push('Make and model');
  if (!(year >= 1980 && year <= new Date().getFullYear() + 1)) out.push('Year');
  if (!c.km || Number(c.km) > 2_000_000) out.push('Km');
  if (!c.fuel) out.push('Fuel');
  if (!c.transmission) out.push('Gearbox');
  if (!c.city) out.push('City');
  for (const q of form.questions) if (!c.condition[q.code]) out.push(q.label);
  for (const s of form.shots) if (s.required && !c.photos[s.code]) out.push(`Photo: ${s.label}`);
  return out;
}

export function addCarPhoto(carId: string, p: { id: string; fileUri: string; bytes: number; sha256: string }) {
  db.runSync('INSERT INTO car_photos (id, car_id, file_uri, bytes, sha256) VALUES (?, ?, ?, ?, ?)', [p.id, carId, p.fileUri, p.bytes, p.sha256]);
}

export async function deleteCar(id: string) {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM cars WHERE id = ?', [id]);
    db.runSync('DELETE FROM car_photos WHERE car_id = ?', [id]);
  });
  await FileSystem.deleteAsync(`${FileSystem.documentDirectory}inspections/${id}/`, { idempotent: true }).catch(() => undefined);
}

/** Cars on this phone that the office does not have yet. */
export function carsOnPhone(): { drafts: number; queued: number } {
  const n = (state: string) => db.getFirstSync<{ n: number }>('SELECT count(*) AS n FROM cars WHERE state = ?', [state])?.n ?? 0;
  return { drafts: n('draft'), queued: n('queued') };
}

export function wipeCars() {
  db.execSync('DELETE FROM cars; DELETE FROM car_photos;');
}

type Upload = (photo: { id: string; mime: string; bytes: number; sha256: string; file_uri: string }) => Promise<void>;

/** One pass: send what is queued, then fetch the form and the state of every sent car. Throws when there is no network. */
export async function syncCars(upload: Upload): Promise<void> {
  for (const car of localCars().filter((c) => c.state === 'queued')) {
    try {
      const wanted = new Set(Object.values(car.data.photos).map((p) => p.mediaId));
      const photos = db.getAllSync<{ id: string; file_uri: string; bytes: number; sha256: string }>('SELECT id, file_uri, bytes, sha256 FROM car_photos WHERE car_id = ? AND uploaded = 0', [car.data.id]);
      for (const p of photos) {
        if (!wanted.has(p.id)) continue; // taken again since
        await upload({ ...p, mime: 'image/jpeg' });
        db.runSync('UPDATE car_photos SET uploaded = 1 WHERE id = ?', [p.id]);
      }
      await api('/inspector/cars', { method: 'POST', json: toBody(car.data) });
      await deleteCar(car.data.id);
    } catch (err) {
      if (!(err instanceof ApiError)) continue; // an upload that failed: tried again on the next pass
      if (err.status === 0) throw err;
      // The office will not take it as it is: hand it back to the inspector with the reason. Anything else is tried again.
      if ([400, 404, 409, 422].includes(err.status)) saveCar(car.data, 'draft', err.message);
    }
  }
  setMeta('car_form', JSON.stringify((await api<{ data: CarForm }>('/inspector/cars/form')).data));
  setMeta('sent_cars', JSON.stringify((await api<{ data: SentCar[] }>('/inspector/cars')).data));
}

function toBody(c: CarData) {
  return {
    id: c.id,
    ...(c.version === null ? {} : { version: c.version }),
    registration: c.registration,
    model_id: c.modelId,
    mfg_year: Number(c.year),
    km: Number(c.km),
    fuel: c.fuel,
    transmission: c.transmission,
    city_slug: c.city,
    condition: c.condition,
    notes: c.notes.trim() || null,
    price_idea_paise: Number(c.price) > 0 ? Number(c.price) * 100 : null,
    location: c.location,
    photos: Object.entries(c.photos).map(([shot_code, p]) => ({ shot_code, media_id: p.mediaId, captured_at: p.capturedAt })),
  };
}
