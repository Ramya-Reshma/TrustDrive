import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, Text, View } from 'react-native';
import { errorText } from './api';
import { CaptureModal, type Guide } from './CaptureModal';
import { colors } from './ui';
import { uploadDealerPhoto } from './upload';

export interface Uploaded {
  mediaId: string;
  uri: string;
}

/**
 * One photo in an onboarding step: take it (or, for documents, choose it from the gallery), upload it
 * straight away as a private dealer document, and show it with a retake button.
 */
export function PhotoSlot({
  label,
  title,
  guide,
  value,
  onChange,
  allowGallery = false,
  onCapturedUri,
}: {
  label: string;
  title: string;
  guide: Guide;
  value: Uploaded | null;
  onChange: (v: Uploaded | null) => void;
  allowGallery?: boolean;
  /** Called with the local photo as soon as it is taken (e.g. to read the location). */
  onCapturedUri?: (uri: string) => void;
}) {
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(uri: string, mime = 'image/jpeg') {
    setBusy(true);
    setError(null);
    try {
      onChange({ mediaId: await uploadDealerPhoto(uri, mime), uri });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function fromGallery() {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
    const a = res.canceled ? null : res.assets[0];
    if (a) await upload(a.uri, a.mimeType === 'image/png' ? 'image/png' : 'image/jpeg');
  }

  function start() {
    if (!allowGallery) return setCamera(true);
    Alert.alert(label, 'Take a photo or choose one', [
      { text: 'Camera', onPress: () => setCamera(true) },
      { text: 'Gallery', onPress: () => void fromGallery() },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  return (
    <View style={{ flex: 1, minWidth: 140, gap: 6 }}>
      <Text style={{ fontSize: 14, color: colors.muted }}>
        {label}
        <Text style={{ color: colors.red }}>*</Text>
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={value ? `Retake ${label}` : `Upload ${label}`}
        onPress={start}
        disabled={busy}
        style={{ height: 120, borderRadius: 16, backgroundColor: colors.greenLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
      >
        {busy ? (
          <ActivityIndicator color={colors.green} />
        ) : value ? (
          <>
            <Image source={{ uri: value.uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            <View style={{ position: 'absolute', top: 8, right: 8, width: 30, height: 30, borderRadius: 15, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: colors.white, fontSize: 16 }}>⟲</Text>
            </View>
          </>
        ) : (
          <>
            <Text style={{ fontSize: 22, color: colors.greenDark }}>⬆</Text>
            <Text style={{ color: colors.greenDark, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>Upload{'\n'}{label}</Text>
          </>
        )}
      </Pressable>
      {error && <Text style={{ color: colors.red, fontSize: 12 }}>{error}</Text>}
      <CaptureModal
        visible={camera}
        title={title}
        guide={guide}
        onCancel={() => setCamera(false)}
        onCaptured={(uri) => {
          setCamera(false);
          onCapturedUri?.(uri);
          void upload(uri);
        }}
      />
    </View>
  );
}
