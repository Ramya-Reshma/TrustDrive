/**
 * Keeps sending queued photos and changes when the app is not on screen.
 * Android runs this task from time to time (at best every 15 minutes) when the phone has a network.
 * If the task is not available (for example in Expo Go), the app still syncs while it is open.
 */
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { syncNow } from './sync';

const TASK = 'trust-drive-inspector-sync';

// Must be defined when the app starts, outside any component.
TaskManager.defineTask(TASK, async () => {
  try {
    await syncNow();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundSync(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(TASK)) return;
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  } catch {
    // Not available here; foreground sync still works.
  }
}
