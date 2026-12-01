import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { Button, colors, styles } from './ui';

/**
 * Full-screen in-app camera (gallery picks are not allowed for inspection photos).
 * A simple frame guide helps the inspector match the required angle.
 */
export function CameraModal({ visible, title, onCancel, onCaptured }: { visible: boolean; title: string; onCancel: () => void; onCaptured: (uri: string) => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const ref = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);

  async function capture() {
    if (!ref.current || busy) return;
    setBusy(true);
    try {
      const photo = await ref.current.takePictureAsync({ quality: 0.7, skipProcessing: false });
      if (photo?.uri) onCaptured(photo.uri);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {!permission ? null : !permission.granted ? (
          <View style={[styles.content, { flex: 1, justifyContent: 'center' }]}>
            <Text style={{ color: '#fff', fontSize: 16, marginBottom: 12 }}>Camera access is needed to take inspection photos.</Text>
            <Button label="Allow camera" onPress={requestPermission} />
            <Button label="Cancel" variant="secondary" onPress={onCancel} style={{ marginTop: 8 }} />
          </View>
        ) : (
          <>
            <CameraView ref={ref} style={{ flex: 1 }} facing="back" />
            <View pointerEvents="none" style={{ position: 'absolute', top: '22%', left: '8%', right: '8%', height: '40%', borderWidth: 2, borderColor: colors.green, borderRadius: 16 }} />
            <View style={{ position: 'absolute', top: 48, left: 16, right: 16, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 12, padding: 12 }}>
              <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>{title}</Text>
              <Text style={{ color: '#ddd', fontSize: 12 }}>Fit the car (or the part) inside the green frame.</Text>
            </View>
            <View style={{ position: 'absolute', bottom: 32, left: 16, right: 16, flexDirection: 'row', gap: 12 }}>
              <Button label="Cancel" variant="secondary" onPress={onCancel} style={{ flex: 1 }} />
              <Button label={busy ? 'Saving…' : 'Take photo'} onPress={capture} disabled={busy} style={{ flex: 2 }} />
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}
