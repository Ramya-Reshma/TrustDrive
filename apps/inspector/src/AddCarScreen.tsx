/** Add a car: details, five condition questions, guided photos. Saved on the phone at every step (see cars.ts). */
import * as Location from 'expo-location';
import { useEffect, useState } from 'react';
import { Alert, Image, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CameraModal } from './CameraModal';
import { addCarPhoto, carForm, deleteCar, missingIn, saveCar, type CarData, type Condition } from './cars';
import { setMeta } from './store';
import { keepPhoto, syncNow } from './sync';
import { Button, Card, Chip, colors, styles } from './ui';

const ANSWERS: { value: Condition; label: string; tone: 'green' | 'amber' | 'red' }[] = [
  { value: 'ok', label: 'Good', tone: 'green' },
  { value: 'minor', label: 'Average', tone: 'amber' },
  { value: 'major', label: 'Poor', tone: 'red' },
];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function AddCarScreen({ start, officeNote, error, onClose }: { start: CarData; officeNote: string | null; error: string | null; onClose: () => void }) {
  const form = carForm();
  const [car, setCar] = useState<CarData>(start);
  const [camera, setCamera] = useState<{ code: string; label: string } | null>(null);
  const [picker, setPicker] = useState<'make' | 'model' | 'city' | null>(null);
  const [showMissing, setShowMissing] = useState(false);

  // Functional update: a photo is stored after an await, when `car` from that render may be old.
  const update = (patch: Partial<CarData> | ((c: CarData) => Partial<CarData>)) =>
    setCar((prev) => {
      const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
      saveCar(next);
      return next;
    });

  // Where the car was checked, if the phone knows. Never blocks the inspector.
  useEffect(() => {
    if (start.location) return;
    let on = true;
    void (async () => {
      try {
        if (!(await Location.requestForegroundPermissionsAsync()).granted) return;
        const pos = (await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 })) ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
        // Kept with the car at the next save; an untouched form is not saved just for this.
        if (on && pos) setCar((prev) => ({ ...prev, location: { lat: pos.coords.latitude, lng: pos.coords.longitude } }));
      } catch {
        /* no location: the office sees the car without it */
      }
    })();
    return () => {
      on = false;
    };
  }, [start.location]);

  if (!form) {
    return (
      <View style={styles.content}>
        <Text style={styles.error}>The form is not on this phone yet. Connect to the internet once, then try again.</Text>
        <Button label="Back" variant="secondary" onPress={onClose} />
      </View>
    );
  }

  const missing = missingIn(car, form);
  const models = form.makes.find((m) => m.name === car.make)?.models ?? [];
  const model = models.find((m) => m.id === car.modelId);

  async function captured(shot: { code: string; label: string }, uri: string) {
    setCamera(null);
    try {
      const p = await keepPhoto(car.id, uri);
      addCarPhoto(car.id, p);
      update((c) => ({ photos: { ...c.photos, [shot.code]: { mediaId: p.id, capturedAt: new Date().toISOString(), uri: p.fileUri } } }));
    } catch {
      Alert.alert('Photo not saved', 'The phone may be full. Free some space and take the photo again.');
    }
  }

  function send() {
    if (missing.length) return setShowMissing(true);
    setMeta('last_city', car.city);
    saveCar(car, 'queued');
    void syncNow();
    onClose();
  }

  function remove() {
    Alert.alert('Delete this car?', 'The details and photos on this phone will be lost.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void deleteCar(car.id).then(onClose) },
    ]);
  }

  const options =
    picker === 'make'
      ? form.makes.map((m) => ({ key: m.name, label: m.name, pick: () => update({ make: m.name, modelId: '' }) }))
      : picker === 'model'
        ? models.map((m) => ({ key: m.id, label: m.name, pick: () => update({ modelId: m.id }) }))
        : form.cities.map((c) => ({ key: c.slug, label: c.name, pick: () => update({ city: c.slug }) }));

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Button label="Back" variant="secondary" onPress={onClose} />
        <Text style={styles.title}>{car.version === null ? 'Add a car' : 'Fix this car'}</Text>
        {officeNote ? <Notice text={`Office: ${officeNote}`} /> : null}
        {error ? <Notice text={error} /> : null}

        <Card>
          <Text style={styles.h2}>1. The car</Text>
          <Text style={styles.label}>Registration number</Text>
          <TextInput
            style={styles.input}
            value={car.registration}
            onChangeText={(v) => update({ registration: v.toUpperCase() })}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={14}
            placeholder="KA05MN1234"
            accessibilityLabel="Registration number"
          />
          <Choose label="Make" value={car.make} onPress={() => setPicker('make')} />
          <Choose label="Model" value={model?.name ?? ''} onPress={() => setPicker('model')} disabled={!car.make} />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1, gap: 8 }}>
              <Text style={styles.label}>Year</Text>
              <TextInput style={styles.input} value={car.year} onChangeText={(v) => update({ year: v.replace(/\D/g, '') })} keyboardType="number-pad" maxLength={4} placeholder="2019" accessibilityLabel="Year" />
            </View>
            <View style={{ flex: 1, gap: 8 }}>
              <Text style={styles.label}>Km</Text>
              <TextInput style={styles.input} value={car.km} onChangeText={(v) => update({ km: v.replace(/\D/g, '') })} keyboardType="number-pad" maxLength={7} placeholder="48000" accessibilityLabel="Km" />
            </View>
          </View>
          <Text style={styles.label}>Fuel</Text>
          <View style={styles.row}>
            {form.fuels.map((f) => (
              <Chip key={f} label={f === 'cng' ? 'CNG' : capital(f)} selected={car.fuel === f} onPress={() => update({ fuel: f })} />
            ))}
          </View>
          <Text style={styles.label}>Gearbox</Text>
          <View style={styles.row}>
            {form.transmissions.map((x) => (
              <Chip key={x} label={capital(x)} selected={car.transmission === x} onPress={() => update({ transmission: x })} />
            ))}
          </View>
          <Choose label="City" value={form.cities.find((c) => c.slug === car.city)?.name ?? ''} onPress={() => setPicker('city')} />
        </Card>

        <Card>
          <Text style={styles.h2}>2. Condition</Text>
          {form.questions.map((q) => (
            <View key={q.code} style={{ gap: 6 }}>
              <Text style={styles.label}>{q.label}</Text>
              <View style={styles.row}>
                {ANSWERS.map((a) => (
                  <Chip key={a.value} label={a.label} tone={a.tone} selected={car.condition[q.code] === a.value} onPress={() => update((c) => ({ condition: { ...c.condition, [q.code]: a.value } }))} />
                ))}
              </View>
            </View>
          ))}
          <Text style={styles.label}>Notes (dealers may read this)</Text>
          <TextInput
            style={[styles.input, { minHeight: 88, textAlignVertical: 'top', paddingTop: 12 }]}
            multiline
            maxLength={1000}
            value={car.notes}
            onChangeText={(v) => update({ notes: v })}
            placeholder="Small dent on the left door"
            accessibilityLabel="Notes"
          />
          <Text style={styles.label}>Your price idea in ₹ (only the office sees this)</Text>
          <TextInput style={styles.input} value={car.price} onChangeText={(v) => update({ price: v.replace(/\D/g, '') })} keyboardType="number-pad" maxLength={9} placeholder="400000" accessibilityLabel="Your price idea in rupees" />
        </Card>

        <Card>
          <Text style={styles.h2}>3. Photos</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {form.shots.map((s) => {
              const photo = car.photos[s.code];
              return (
                <Pressable
                  key={s.code}
                  accessibilityRole="button"
                  accessibilityLabel={`${photo ? 'Take again' : 'Take photo'}: ${s.label}`}
                  onPress={() => setCamera(s)}
                  style={{ width: '47%', borderWidth: 1, borderRadius: 12, borderColor: photo ? colors.green : colors.line, overflow: 'hidden', backgroundColor: colors.white }}
                >
                  <View style={{ height: 96, alignItems: 'center', justifyContent: 'center', backgroundColor: photo ? colors.greenLight : colors.canvas }}>
                    {photo?.uri ? <Image source={{ uri: photo.uri }} style={{ width: '100%', height: 96 }} /> : <Text style={{ fontSize: 24, color: colors.green }}>{photo ? '✓' : '+'}</Text>}
                  </View>
                  <Text style={{ padding: 8, fontSize: 13, fontWeight: '600', color: colors.ink }}>
                    {s.label}
                    {s.required ? '' : ' (if needed)'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Card>

        {showMissing && missing.length ? <Notice text={`Still needed: ${missing.join(', ')}`} /> : null}
        <Button label="Send to the office" onPress={send} />
        <Text style={styles.muted}>No network? Send anyway. The car goes when the phone is online.</Text>
        {car.version === null ? <Button label="Delete this car" variant="secondary" onPress={remove} /> : null}
      </ScrollView>

      <CameraModal visible={!!camera} title={camera?.label ?? ''} onCancel={() => setCamera(null)} onCaptured={(uri) => camera && void captured(camera, uri)} />
      <Modal visible={!!picker} animationType="slide" onRequestClose={() => setPicker(null)}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 48 }]}>
          <Button label="Back" variant="secondary" onPress={() => setPicker(null)} />
          {options.map((o) => (
            <Pressable
              key={o.key}
              accessibilityRole="button"
              onPress={() => {
                o.pick();
                setPicker(null);
              }}
              style={[styles.card, { minHeight: 52, justifyContent: 'center' }]}
            >
              <Text style={{ fontSize: 16, color: colors.ink }}>{o.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </Modal>
    </>
  );
}

function Choose({ label, value, onPress, disabled }: { label: string; value: string; onPress: () => void; disabled?: boolean }) {
  return (
    <>
      <Text style={styles.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value || 'not chosen'}`} disabled={disabled} onPress={onPress} style={[styles.input, { justifyContent: 'center', opacity: disabled ? 0.5 : 1 }]}>
        <Text style={{ fontSize: 16, color: value ? colors.ink : colors.muted }}>{value || 'Choose'}</Text>
      </Pressable>
    </>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <View style={[styles.banner, { backgroundColor: colors.amberLight }]}>
      <Text style={{ color: colors.amber, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}
