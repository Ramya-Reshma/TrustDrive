import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { Button, colors, styles } from './ui';

export type Guide = 'oval' | 'box' | 'card';

const HINT: Record<Guide, string> = {
  oval: 'Please keep your face inside the circle',
  box: 'Please keep the front of your place of business in the box',
  card: 'Fit the whole document inside the frame',
};

/**
 * Full-screen camera with a guide: an oval for the owner's selfie (front camera), a box for the
 * place of business and a card frame for documents (back camera).
 */
export function CaptureModal({ visible, title, guide, onCancel, onCaptured }: { visible: boolean; title: string; guide: Guide; onCancel: () => void; onCaptured: (uri: string) => void }) {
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
            <Text style={{ color: '#fff', fontSize: 16, marginBottom: 12 }}>Camera access is needed for this photo.</Text>
            <Button label="Allow camera" onPress={requestPermission} />
            <Button label="Cancel" variant="secondary" onPress={onCancel} style={{ marginTop: 8 }} />
          </View>
        ) : (
          <>
            <CameraView ref={ref} style={{ flex: 1 }} facing={guide === 'oval' ? 'front' : 'back'} />
            <View pointerEvents="none" style={{ position: 'absolute', borderWidth: 3, ...frame }} />
            <View style={{ position: 'absolute', top: 44, left: 16, right: 16, flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ flex: 1, color: '#fff', fontSize: 20, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close camera" onPress={onCancel} hitSlop={12}>
                <Text style={{ color: '#fff', fontSize: 26 }}>✕</Text>
              </Pressable>
            </View>
            <Text style={{ position: 'absolute', bottom: 150, left: 24, right: 24, color: '#fff', fontSize: 15, textAlign: 'center' }}>{HINT[guide]}</Text>
            <View style={{ position: 'absolute', bottom: 40, left: 0, right: 0, alignItems: 'center' }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Take photo"
                onPress={capture}
                disabled={busy}
                style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.5 : 1 }}
              >
                <Text style={{ color: colors.greenDark, fontWeight: '800', textAlign: 'center', fontSize: 13 }}>{busy ? '…' : 'CLICK\nPHOTO'}</Text>
              </Pressable>
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}
