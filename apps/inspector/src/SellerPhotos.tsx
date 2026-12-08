/**
 * The seller's 20 original photos for a TrustDrive verified listing, so the inspector can compare them with the car.
 * Loaded from the API when online (they are never stored on the phone); the server only shows them to the inspector
 * assigned to the job and logs every view.
 */
import { useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { api } from './api';
import { uploadTarget } from './sync';
import { Card, colors, styles } from './ui';

type Photo = { media_id: string; label: string };

export function SellerPhotos({ jobId }: { jobId: string }) {
  const [photos, setPhotos] = useState<(Photo & { url: string | null })[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<(Photo & { url: string | null }) | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await api<{ data: { seller_photos: Photo[] } }>(`/inspector/jobs/${jobId}`);
        const list = r.data.seller_photos.map((p) => ({ ...p, url: null as string | null }));
        if (!cancelled) setPhotos(list);
        for (const p of list) {
          const u = await api<{ data: { url: string } }>(`/media/${p.media_id}/url`).catch(() => null);
          if (cancelled) return;
          if (u) setPhotos((cur) => cur?.map((x) => (x.media_id === p.media_id ? { ...x, url: uploadTarget(u.data.url) } : x)) ?? cur);
        }
      } catch {
        if (!cancelled) setError('The seller’s photos load when the phone is online.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobId]);

  return (
    <Card>
      <Text style={styles.h2}>Seller’s original photos{photos ? ` (${photos.length})` : ''}</Text>
      {error && <Text style={styles.muted}>{error}</Text>}
      {!photos && !error && <Text style={styles.muted}>Loading…</Text>}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {photos?.map((p) => (
          <Pressable key={p.media_id} onPress={() => setOpen(p)} accessibilityRole="button" accessibilityLabel={`Open photo: ${p.label}`} style={{ width: 112, gap: 4 }}>
            <View style={{ width: 112, height: 84, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.canvas }}>
              {p.url && <Image source={{ uri: p.url }} style={{ width: 112, height: 84 }} />}
            </View>
            <Text numberOfLines={1} style={{ fontSize: 12, color: colors.ink }}>
              {p.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      <Modal visible={!!open} transparent animationType="fade" onRequestClose={() => setOpen(null)}>
        <Pressable onPress={() => setOpen(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', alignItems: 'center', justifyContent: 'center', padding: 16, gap: 12 }}>
          {open?.url && <Image source={{ uri: open.url }} style={{ width: '100%', height: '75%' }} resizeMode="contain" />}
          <Text style={{ color: '#fff' }}>{open?.label} · tap to close</Text>
        </Pressable>
      </Modal>
    </Card>
  );
}
