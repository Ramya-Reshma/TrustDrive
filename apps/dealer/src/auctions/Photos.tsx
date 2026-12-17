import type { DealerAuctionView } from '@trust-drive/contracts';
import { steadyLinks } from '@trust-drive/partners-kit/photo-links';
import { useRef, useState, type ComponentRef } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { reachable } from '../shared/api';
import { useLang } from '../shared/i18n';
import { colors } from '../shared/ui';

const steady = steadyLinks();
/** The address to load a car photo from. It stays the same when a list is read again, so the photo is loaded once. */
export const photoLink = (url: string) => steady(reachable(url));

/** The car's photos, one across the screen: swipe for the next one, touch one to see it whole. */
export function Photos({ photos, height }: { photos: DealerAuctionView['photos']; height: number }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const [at, setAt] = useState(0);
  const [whole, setWhole] = useState(false);
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const large = useRef<ComponentRef<typeof ScrollView>>(null);

  const follow = (e: NativeSyntheticEvent<NativeScrollEvent>) => setAt(Math.round(e.nativeEvent.contentOffset.x / screen.width));
  const swipe = { horizontal: true, pagingEnabled: true, showsHorizontalScrollIndicator: false, onScroll: follow, scrollEventThrottle: 64 };
  const close = () => {
    strip.current?.scrollTo({ x: at * screen.width, animated: false }); // the page shows the photo that was looked at last
    setWhole(false);
  };
  const count = (
    <Text style={{ backgroundColor: 'rgba(0,0,0,0.65)', color: colors.white, fontSize: 14, fontWeight: '700', borderRadius: 8, overflow: 'hidden', paddingHorizontal: 9, paddingVertical: 5 }}>
      {at + 1}/{photos.length}
    </Text>
  );

  return (
    <View style={{ height, backgroundColor: colors.line }}>
      <ScrollView ref={strip} {...swipe}>
        {photos.map((p, i) => (
          <Pressable key={i} accessibilityRole="imagebutton" accessibilityLabel={t.common.photo(i + 1)} onPress={() => setWhole(true)}>
            <Image source={{ uri: photoLink(p.url) }} style={{ width: screen.width, height }} resizeMode="cover" />
          </Pressable>
        ))}
      </ScrollView>
      {photos.length > 1 && <View style={{ position: 'absolute', left: 12, bottom: 12 }}>{count}</View>}

      <Modal visible={whole} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: '#000000' }}>
          <ScrollView ref={large} {...swipe} onContentSizeChange={() => large.current?.scrollTo({ x: at * screen.width, animated: false })}>
            {photos.map((p, i) => (
              <Image key={i} accessibilityLabel={t.common.photo(i + 1)} source={{ uri: photoLink(p.url) }} style={{ width: screen.width, height: screen.height }} resizeMode="contain" />
            ))}
          </ScrollView>
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 20, alignItems: 'center', pointerEvents: 'none' }}>{count}</View>
          <Pressable accessibilityRole="button" accessibilityLabel={t.app.closePayment} onPress={close} style={{ position: 'absolute', top: insets.top + 8, right: 12, width: 48, height: 48, borderRadius: 24, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 22, fontWeight: '700', color: colors.ink }}>✕</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}
