import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, Text, View } from 'react-native';
import { CaptureModal, type Guide } from './CaptureModal';
import { useLang } from '../shared/i18n';
import { colors } from '../shared/ui';
import { uploadDealerPhoto } from './upload';

export interface Uploaded {
  mediaId: string;
  uri: string;
}

/**
 * One photo: take it (or, for papers, choose it from the gallery). It is uploaded straight away as a private dealer
 * document, and can be taken again. If the upload fails the photo is kept and can be sent again without retaking it.
 */
export function PhotoSlot({
  label,
  guide,
  value,
  onChange,
  allowGallery = false,
  optional = false,
  onTaken,
}: {
  label: string;
  guide: Guide;
  value: Uploaded | null;
  onChange: (v: Uploaded) => void;
  allowGallery?: boolean;
  optional?: boolean;
  /** Called as soon as the photo is taken (e.g. to read the location). */
  onTaken?: () => void;
}) {
  const { t, error: say } = useLang();
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unsent, setUnsent] = useState<{ uri: string; mime: string; failed: unknown } | null>(null);

  async function upload(uri: string, mime: string) {
    setBusy(true);
    setUnsent(null);
    try {
      onChange({ mediaId: await uploadDealerPhoto(uri, mime), uri });
    } catch (failed) {
      setUnsent({ uri, mime, failed });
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
    Alert.alert(label, t.app.choosePhoto, [
      { text: t.app.cancel, style: 'cancel' },
      { text: t.app.gallery, onPress: () => void fromGallery() },
      { text: t.app.camera, onPress: () => setCamera(true) },
    ]);
  }

  return (
    <View style={{ flexGrow: 1, flexBasis: '45%', gap: 6 }}>
      <Text style={{ fontSize: 15, color: colors.ink }}>
        {label}
        {optional ? ` (${t.common.optional})` : <Text style={{ color: colors.red }}>*</Text>}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={value ? `${t.onboarding.change}: ${label}` : t.onboarding.uploadFor(label)} onPress={start} disabled={busy} style={{ height: 130, borderRadius: 16, backgroundColor: colors.greenLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', padding: value ? 0 : 8 }}>
        {busy ? (
          <ActivityIndicator accessibilityLabel={t.onboarding.uploading} color={colors.green} />
        ) : value ? (
          <>
            <Image source={{ uri: value.uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            <Text style={{ position: 'absolute', top: 8, right: 8, backgroundColor: colors.ink, color: colors.white, borderRadius: 10, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 3, fontSize: 13 }}>{t.onboarding.change}</Text>
          </>
        ) : (
          <>
            <Text style={{ fontSize: 24, color: colors.greenDark }}>⬆</Text>
            <Text style={{ color: colors.greenDark, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>{t.onboarding.uploadFor(label)}</Text>
          </>
        )}
      </Pressable>
      {unsent && !busy && (
        <Pressable accessibilityRole="button" onPress={() => void upload(unsent.uri, unsent.mime)} style={{ minHeight: 46, justifyContent: 'center' }}>
          <Text style={{ color: colors.red, fontSize: 14 }}>{say(unsent.failed)}</Text>
          <Text style={{ color: colors.greenDark, fontSize: 15, fontWeight: '700' }}>{t.app.retry}</Text>
        </Pressable>
      )}
      <CaptureModal
        visible={camera}
        title={label}
        guide={guide}
        onCancel={() => setCamera(false)}
        onCaptured={(uri) => {
          setCamera(false);
          onTaken?.();
          void upload(uri, 'image/jpeg');
        }}
      />
    </View>
  );
}
