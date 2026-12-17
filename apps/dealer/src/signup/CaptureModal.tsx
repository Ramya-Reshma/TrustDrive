import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Linking, Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLang } from '../shared/i18n';
import { Button, colors, styles } from '../shared/ui';

export type Guide = 'oval' | 'box' | 'card' | 'free';

/**
 * Full-screen camera with a guide: an oval for the owner's selfie (front camera), a box for the
 * place of business and a card frame for documents (back camera). 'free' shows no guide.
 */
export function CaptureModal({ visible, title, guide, onCancel, onCaptured }: { visible: boolean; title: string; guide: Guide; onCancel: () => void; onCaptured: (uri: string) => void }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const ref = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);

  async function capture() {
    if (!ref.current || busy) return;
    setBusy(true);
    try {
      const photo = await ref.current.takePictureAsync({ quality: 0.7 });
      if (photo?.uri) onCaptured(photo.uri);
    } finally {
      setBusy(false);
    }
  }

  const frame =
    guide === 'oval'
      ? { top: '22%' as const, left: '15%' as const, right: '15%' as const, height: '45%' as const, borderRadius: 999, borderColor: '#ef4444', borderStyle: 'dashed' as const }
      : guide === 'box'
        ? { top: '22%' as const, left: '12%' as const, right: '12%' as const, height: '38%' as const, borderRadius: 16, borderColor: colors.white, borderStyle: 'dashed' as const }
        : { top: '30%' as const, left: '6%' as const, right: '6%' as const, height: '28%' as const, borderRadius: 12, borderColor: colors.green, borderStyle: 'solid' as const };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {!permission ? null : !permission.granted ? (
          <View style={[styles.content, { flex: 1, justifyContent: 'center' }]}>
            <Text style={{ color: '#fff', fontSize: 16, marginBottom: 12 }}>{t.app.needCamera}</Text>
            <Button label={t.app.allowCamera} onPress={() => void (permission.canAskAgain ? requestPermission() : Linking.openSettings())} />
            <Button label={t.app.cancel} variant="secondary" onPress={onCancel} style={{ marginTop: 8 }} />
          </View>
        ) : (
          <>
            <CameraView ref={ref} style={{ flex: 1 }} facing={guide === 'oval' ? 'front' : 'back'} />
            {guide !== 'free' && <View pointerEvents="none" style={{ position: 'absolute', borderWidth: 3, ...frame }} />}
            <View style={{ position: 'absolute', top: insets.top + 8, left: 16, right: 16, flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ flex: 1, color: '#fff', fontSize: 20, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t.app.closeCamera} onPress={onCancel} hitSlop={12}>
                <Text style={{ color: '#fff', fontSize: 26 }}>✕</Text>
              </Pressable>
            </View>
            {guide !== 'free' && <Text style={{ position: 'absolute', bottom: insets.bottom + 132, left: 24, right: 24, color: '#fff', fontSize: 16, textAlign: 'center' }}>{t.app.hints[guide]}</Text>}
            <View style={{ position: 'absolute', bottom: insets.bottom + 32, left: 0, right: 0, alignItems: 'center' }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.app.takePhoto}
                onPress={capture}
                disabled={busy}
                style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.5 : 1 }}
              >
                <Text style={{ color: colors.greenDark, fontWeight: '800', textAlign: 'center', fontSize: 13 }}>{busy ? '…' : t.app.takePhoto}</Text>
              </Pressable>
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}
