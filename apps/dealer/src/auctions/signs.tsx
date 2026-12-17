import type { ReactNode } from 'react';
import { View } from 'react-native';

/** Small signs made of plain shapes: the same on every phone, with no picture or package to load. */
function Disc({ size, colour, children }: { size: number; colour: string; children: ReactNode }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colour, alignItems: 'center', justifyContent: 'center' }}>{children}</View>;
}

/** All is well. `on` is the colour behind the sign. */
export function TickSign({ size = 22, colour, on }: { size?: number; colour: string; on: string }) {
  const line = size * 0.13;
  return (
    <Disc size={size} colour={colour}>
      <View style={{ width: size * 0.29, height: size * 0.52, marginTop: -size * 0.1, borderColor: on, borderRightWidth: line, borderBottomWidth: line, transform: [{ rotate: '45deg' }] }} />
    </Disc>
  );
}

/** You are needed. `on` is the colour behind the sign. */
export function AlertSign({ size = 22, colour, on }: { size?: number; colour: string; on: string }) {
  const line = size * 0.15;
  return (
    <Disc size={size} colour={colour}>
      <View style={{ width: line, height: size * 0.34, borderRadius: line / 2, backgroundColor: on }} />
      <View style={{ width: line, height: line, borderRadius: line / 2, backgroundColor: on, marginTop: size * 0.08 }} />
    </Disc>
  );
}

export function ClockSign({ size = 21, colour }: { size?: number; colour: string }) {
  const line = size * 0.11;
  const face = size * 0.86;
  const middle = face / 2 - line; // inside the ring
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'flex-end' }}>
      <View style={{ position: 'absolute', top: 0, width: size * 0.32, height: line, borderRadius: line / 2, backgroundColor: colour }} />
      <View style={{ width: face, height: face, borderRadius: face / 2, borderWidth: line, borderColor: colour }}>
        <View style={{ position: 'absolute', left: middle - line / 2, top: middle - size * 0.22, width: line, height: size * 0.22 + line / 2, borderRadius: line / 2, backgroundColor: colour }} />
        <View style={{ position: 'absolute', left: middle - line / 2, top: middle - line / 2, width: size * 0.22, height: line, borderRadius: line / 2, backgroundColor: colour }} />
      </View>
    </View>
  );
}

export function BackSign({ size = 24, colour }: { size?: number; colour: string }) {
  const line = size * 0.12;
  return <View style={{ width: size * 0.5, height: size * 0.5, marginLeft: size * 0.2, borderColor: colour, borderLeftWidth: line, borderBottomWidth: line, transform: [{ rotate: '45deg' }] }} />;
}
