import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';
import { api } from '../shared/api';

export type AlertState = 'on' | 'ask' | 'blocked' | 'missing';

/**
 * Alerts on this phone, through Firebase. They need a build of our own with the Firebase project's file; inside Expo Go
 * on Android the module cannot even be loaded, so it is loaded only when it can work.
 */
const usable = Platform.OS === 'android' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
type Notifications = typeof import('expo-notifications');
let loaded: Notifications | null = null;
function notifications(): Notifications | null {
  if (!usable) return null;
  if (!loaded) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- see above: loaded on demand
    loaded = require('expo-notifications') as Notifications;
    loaded.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }) });
  }
  return loaded;
}

/** Tells the server which phone this is. `ask` shows the phone's own question; without it nothing is asked. */
export async function turnOnAlerts(ask: boolean): Promise<AlertState> {
  const n = notifications();
  if (!n) return 'missing';
  try {
    // Android shows no alert, and asks no permission, before the app has a channel.
    await n.setNotificationChannelAsync('alerts', { name: 'Alerts', importance: n.AndroidImportance.HIGH, sound: 'default' });
    let permission = await n.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain && ask) permission = await n.requestPermissionsAsync();
    if (!permission.granted) return permission.canAskAgain ? 'ask' : 'blocked';
    const token = await n.getDevicePushTokenAsync();
    await api('/me/devices', { method: 'PUT', json: { push_token: String(token.data), platform: 'android' } });
    return 'on';
  } catch {
    return 'missing';
  }
}

/** The address an alert leads to. Firebase alerts carry it in different places depending on how the phone showed them. */
function linkOf(response: import('expo-notifications').NotificationResponse): string | null {
  const { content, trigger } = response.notification.request;
  const remote = trigger && 'remoteMessage' in trigger ? (trigger as { remoteMessage?: { data?: Record<string, unknown> } }).remoteMessage?.data : undefined;
  const link = (content.data as Record<string, unknown> | null)?.link ?? remote?.link;
  return typeof link === 'string' ? link : null;
}

/** Calls `open` when an alert is tapped, also when the tap started the app. */
export function onAlertTapped(open: (link: string) => void): () => void {
  const n = notifications();
  if (!n) return () => undefined;
  const handle = (r: import('expo-notifications').NotificationResponse | null) => {
    const link = r && linkOf(r);
    if (link) open(link);
  };
  handle(n.getLastNotificationResponse());
  n.clearLastNotificationResponse();
  const sub = n.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}

/** The phone can give the app a new token at any time. */
export function onTokenChanged(): () => void {
  const n = notifications();
  if (!n) return () => undefined;
  const sub = n.addPushTokenListener(() => void turnOnAlerts(false));
  return () => sub.remove();
}
