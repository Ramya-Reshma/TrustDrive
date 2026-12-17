import type { Place } from '@trust-drive/partners-kit/links';
import { createContext, useContext, useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

export const TABS = ['home', 'auctions', 'money', 'alerts', 'account'] as const;
export type Tab = (typeof TABS)[number];
export type Route = Place | { screen: 'alerts' | 'account' } | { screen: 'auctions'; tab?: string } | { screen: 'onboarding' };

interface Nav {
  open: (route: Route) => void;
  back: () => void;
  /** How many pages lie on top of the tab. At 0 the tab itself is on the screen. */
  pages: number;
}
export const NavContext = createContext<Nav>({ open: () => {}, back: () => {}, pages: 0 });
export const useNav = () => useContext(NavContext);

/** Handles Android's back button while this is on the screen. `fn` returns true when it dealt with it. */
export function useBack(fn: () => boolean) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
    return () => sub.remove();
  }, []);
}
