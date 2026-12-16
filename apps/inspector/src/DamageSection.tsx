/**
 * Body damage and fault codes. The inspector taps a panel on a simple top view of the car, says what is wrong, how bad
 * it is, and takes a photo (a mark without a photo is refused by the server). Everything is saved on the phone first
 * and sent when there is a signal. A mark is recorded on the server before its photo is attached, so the mark is
 * queued first and the photo is kept after it.
 */
import { useState } from 'react';
import { Image, Pressable, Text, TextInput, View } from 'react-native';
import { CameraModal } from './CameraModal';
import { getMedia, uuid, type LocalDamage, type LocalInspection } from './store';
import { storePhoto } from './sync';
import { Button, Card, Chip, colors, styles } from './ui';

export const PANELS: { code: string; label: string }[] = [
  { code: 'front_bumper', label: 'Front bumper' },
  { code: 'bonnet', label: 'Bonnet' },
  { code: 'fender_fl', label: 'Front left wing' },
  { code: 'fender_fr', label: 'Front right wing' },
  { code: 'door_fl', label: 'Front left door' },
  { code: 'door_fr', label: 'Front right door' },
  { code: 'door_rl', label: 'Rear left door' },
  { code: 'door_rr', label: 'Rear right door' },
  { code: 'roof', label: 'Roof' },
  { code: 'quarter_rl', label: 'Rear left quarter' },
  { code: 'quarter_rr', label: 'Rear right quarter' },
  { code: 'boot', label: 'Boot lid' },
  { code: 'rear_bumper', label: 'Rear bumper' },
];
const SHORT: Record<string, string> = { front_bumper: 'Front bumper', bonnet: 'Bonnet', fender_fl: 'Wing L', fender_fr: 'Wing R', door_fl: 'Door FL', door_fr: 'Door FR', door_rl: 'Door RL', door_rr: 'Door RR', roof: 'Roof', quarter_rl: 'Quarter L', quarter_rr: 'Quarter R', boot: 'Boot', rear_bumper: 'Rear bumper' };
const TYPES: LocalDamage['type'][] = ['scratch', 'dent', 'crack', 'rust', 'repaint', 'missing', 'other'];
const SEVERITY: { value: 1 | 2 | 3; label: string; tone: 'amber' | 'red' | 'grey' }[] = [
  { value: 1, label: 'Small', tone: 'grey' },
  { value: 2, label: 'Medium', tone: 'amber' },
  { value: 3, label: 'Big', tone: 'red' },
];
const OBD_STATUS = ['stored', 'pending', 'permanent'] as const;
export const OBD_PATTERN = /^[PBCU][0-9A-F]{4}$/i;

interface Draft {
  id: string;
  isNew: boolean;
  panel: string;
  type: LocalDamage['type'];
  severity: 1 | 2 | 3;
  note: string;
  photoUri: string | null;
}

export function DamageSection({
  insp,
  update,
  queue,
  locked,
  photoReopened,
  onSaved,
}: {
  insp: LocalInspection;
  update: (patch: Partial<LocalInspection>) => void;
  queue: (type: string, payload: Record<string, unknown>) => void;
  /** The whole inspection is closed to changes. */
  locked: boolean;
  /** QC asked for a new photo of these marks. */
  photoReopened: Set<string>;
  onSaved: () => void;
}) {
  const damages = (insp.damages ?? []).filter((d) => !d.deleted);
  const obd = insp.obd ?? [];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [camera, setCamera] = useState<{ forDraft: boolean; id: string } | null>(null);
  const [code, setCode] = useState('');
  const [codeNote, setCodeNote] = useState('');
  const [codeStatus, setCodeStatus] = useState<(typeof OBD_STATUS)[number]>('stored');
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);

  const countOn = (panel: string) => damages.filter((d) => d.panel === panel).length;
  const open = (panel: string) => {
    if (locked) return;
    setError(null);
    setDraft({ id: uuid(), isNew: true, panel, type: 'scratch', severity: 1, note: '', photoUri: null });
  };
  const edit = (d: LocalDamage) => {
    if (locked) return;
    setError(null);
    setDraft({ id: d.id, isNew: false, panel: d.panel, type: d.type, severity: d.severity, note: d.note, photoUri: null });
  };

  function upsert(d: LocalDamage) {
    queue('UPSERT_DAMAGE', { damage_id: d.id, panel_code: d.panel, damage_type: d.type, severity: d.severity, note: d.note || null, deleted: !!d.deleted, updated_at: new Date().toISOString() });
  }

  async function save() {
    if (!draft) return;
    const hasPhoto = !!draft.photoUri || !!insp.damages?.find((d) => d.id === draft.id)?.photoId;
    if (!hasPhoto) {
      setError('Take a photo of the damage first.');
      return;
    }
    const prev = (insp.damages ?? []).find((d) => d.id === draft.id);
    const next: LocalDamage = { id: draft.id, panel: draft.panel, type: draft.type, severity: draft.severity, note: draft.note.trim(), photoId: prev?.photoId ?? null, deleted: false };
    // The mark goes into the queue before its photo is kept, so the server has the mark when the photo arrives.
    upsert(next);
    if (draft.photoUri) next.photoId = await storePhoto(insp.id, draft.photoUri, { damage_id: draft.id }, null);
    update({ damages: [...(insp.damages ?? []).filter((d) => d.id !== draft.id), next] });
    setError(null);
    setDraft(null);
    onSaved();
  }

  function remove() {
    if (!draft || draft.isNew) return setDraft(null);
    const prev = (insp.damages ?? []).find((d) => d.id === draft.id);
    if (prev) {
      upsert({ ...prev, deleted: true });
      update({ damages: (insp.damages ?? []).map((d) => (d.id === draft.id ? { ...d, deleted: true } : d)) });
    }
    setDraft(null);
  }

  async function retake(id: string, uri: string) {
    const prev = (insp.damages ?? []).find((d) => d.id === id);
    if (!prev) return;
    const photoId = await storePhoto(insp.id, uri, { damage_id: id }, null);
    update({ damages: (insp.damages ?? []).map((d) => (d.id === id ? { ...d, photoId } : d)) });
    onSaved();
  }

  function addCode() {
    const c = code.trim().toUpperCase();
    if (!OBD_PATTERN.test(c)) {
      setCodeError('A fault code looks like P0301: a letter P, B, C or U and four digits or letters A to F.');
      return;
    }
    setCodeError(null);
    const id = uuid();
    queue('ADD_OBD_CODE', { obd_id: id, code: c, description: codeNote.trim() || undefined, status: codeStatus });
    update({ obd: [...obd, { id, code: c, description: codeNote.trim(), status: codeStatus }] });
    setCode('');
    setCodeNote('');
  }

  const Panel = ({ code: c, style }: { code: string; style?: object }) => {
    const n = countOn(c);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${PANELS.find((p) => p.code === c)?.label}${n ? `, ${n} marked` : ''}`}
        onPress={() => open(c)}
        style={[{ borderWidth: 1.5, borderColor: n ? colors.red : colors.line, backgroundColor: n ? '#fdecec' : colors.white, borderRadius: 10, alignItems: 'center', justifyContent: 'center', padding: 4 }, style]}
      >
        <Text style={{ fontSize: 12, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>{SHORT[c]}</Text>
        {n > 0 && <Text style={{ fontSize: 12, color: colors.red, fontWeight: '800' }}>{n}</Text>}
      </Pressable>
    );
  };

  const draftPhotoUri = draft?.photoUri ?? (draft ? getMedia((insp.damages ?? []).find((d) => d.id === draft.id)?.photoId ?? '')?.file_uri : null) ?? null;

  return (
    <>
      <Card>
        <Text style={styles.h2}>Body damage</Text>
        <Text style={styles.muted}>Tap the part of the car. Top view, front of the car is at the top.</Text>
        <View style={{ alignSelf: 'center', width: 260, gap: 6 }}>
          <Panel code="front_bumper" style={{ height: 40 }} />
          <View style={{ flexDirection: 'row', gap: 6, height: 300 }}>
            <View style={{ flex: 1, gap: 6 }}>
              <Panel code="fender_fl" style={{ flex: 1 }} />
              <Panel code="door_fl" style={{ flex: 1 }} />
              <Panel code="door_rl" style={{ flex: 1 }} />
              <Panel code="quarter_rl" style={{ flex: 1 }} />
            </View>
            <View style={{ flex: 1.1, gap: 6 }}>
              <Panel code="bonnet" style={{ flex: 1 }} />
              <Panel code="roof" style={{ flex: 2 }} />
              <Panel code="boot" style={{ flex: 1 }} />
            </View>
            <View style={{ flex: 1, gap: 6 }}>
              <Panel code="fender_fr" style={{ flex: 1 }} />
              <Panel code="door_fr" style={{ flex: 1 }} />
              <Panel code="door_rr" style={{ flex: 1 }} />
              <Panel code="quarter_rr" style={{ flex: 1 }} />
            </View>
          </View>
          <Panel code="rear_bumper" style={{ height: 40 }} />
        </View>

        {damages.length === 0 && <Text style={styles.muted}>No damage marked.</Text>}
        {damages.map((d) => {
          const m = d.photoId ? getMedia(d.photoId) : null;
          return (
            <View key={d.id} style={[styles.row, { justifyContent: 'space-between' }]}>
              <Pressable style={[styles.row, { flex: 1 }]} onPress={() => edit(d)} accessibilityRole="button">
                {m ? <Image source={{ uri: m.file_uri }} style={{ width: 56, height: 42, borderRadius: 6 }} /> : null}
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>
                    {PANELS.find((p) => p.code === d.panel)?.label} · {d.type}
                  </Text>
                  <Text style={styles.muted}>{SEVERITY.find((s) => s.value === d.severity)?.label}{d.note ? ` · ${d.note}` : ''}</Text>
                </View>
              </Pressable>
              {photoReopened.has(d.id) && <Chip label="Retake photo" tone="amber" selected onPress={() => setCamera({ forDraft: false, id: d.id })} />}
            </View>
          );
        })}
      </Card>

      {draft && (
        <Card>
          <Text style={styles.h2}>{PANELS.find((p) => p.code === draft.panel)?.label}</Text>
          <Text style={styles.label}>What is wrong</Text>
          <View style={styles.row}>
            {TYPES.map((t) => (
              <Chip key={t} label={t} selected={draft.type === t} onPress={() => setDraft({ ...draft, type: t })} />
            ))}
          </View>
          <Text style={styles.label}>How bad</Text>
          <View style={styles.row}>
            {SEVERITY.map((s) => (
              <Chip key={s.value} label={s.label} tone={s.tone} selected={draft.severity === s.value} onPress={() => setDraft({ ...draft, severity: s.value })} />
            ))}
          </View>
          <TextInput style={styles.input} placeholder="Note (optional)" value={draft.note} onChangeText={(v) => setDraft({ ...draft, note: v })} maxLength={300} />
          <View style={styles.row}>
            {draftPhotoUri ? <Image source={{ uri: draftPhotoUri }} style={{ width: 56, height: 42, borderRadius: 6 }} /> : null}
            <Chip label={draftPhotoUri ? 'Retake photo' : 'Take photo (required)'} tone="amber" selected={!draftPhotoUri} onPress={() => setCamera({ forDraft: true, id: draft.id })} />
          </View>
          {error && <Text style={styles.error}>{error}</Text>}
          <Button label="Save damage" onPress={save} />
          <Button label={draft.isNew ? 'Cancel' : 'Remove this mark'} variant="secondary" onPress={remove} />
        </Card>
      )}

      <Card>
        <Text style={styles.h2}>Fault codes (OBD)</Text>
        <Text style={styles.muted}>Only if the scanner shows any. Type them as shown, for example P0301.</Text>
        {obd.map((o) => (
          <Text key={o.id} style={styles.label}>
            {o.code} · {o.status}
            {o.description ? ` · ${o.description}` : ''}
          </Text>
        ))}
        {!locked && (
          <>
            <TextInput style={styles.input} autoCapitalize="characters" autoCorrect={false} placeholder="P0301" value={code} onChangeText={setCode} maxLength={5} />
            <TextInput style={styles.input} placeholder="What it means (optional)" value={codeNote} onChangeText={setCodeNote} maxLength={200} />
            <View style={styles.row}>
              {OBD_STATUS.map((s) => (
                <Chip key={s} label={s} selected={codeStatus === s} onPress={() => setCodeStatus(s)} />
              ))}
            </View>
            {codeError && <Text style={styles.error}>{codeError}</Text>}
            <Button label="Add code" variant="secondary" onPress={addCode} disabled={!code.trim()} />
          </>
        )}
      </Card>

      <CameraModal
        visible={!!camera}
        title="Damage photo"
        onCancel={() => setCamera(null)}
        onCaptured={(uri) => {
          const c = camera;
          setCamera(null);
          if (!c) return;
          if (c.forDraft) {
            setError(null);
            setDraft((d) => (d ? { ...d, photoUri: uri } : d));
          }
          else void retake(c.id, uri);
        }}
      />
    </>
  );
}
