import { useEffect, useState, useSyncExternalStore } from 'react';

/** The app's own offline copy (service worker): is it complete, and is a newer version waiting? */

let newer = false;
const listeners = new Set<() => void>();

export function newerVersionSaved() {
  newer = true;
  listeners.forEach((l) => l());
}

type Updater = (reloadPage?: boolean) => Promise<void>;
let updater: Updater | null = null;
/** main.tsx hands over vite-plugin-pwa's update function (it asks the waiting worker to take over, then reloads). */
export function setUpdater(fn: Updater) { updater = fn; }

/**
 * Windows of this app talk over one channel. "Update now" first asks every other window whether someone is signed in
 * there: a new version must never replace the page under someone who is typing. Windows where nobody is signed in
 * reload together with this one, so no window keeps running the old version against the new files.
 */
const CHANNEL = 'clinbridge-windows';
export function watchWindows(isSignedIn: () => boolean) {
  if (typeof BroadcastChannel === 'undefined') return;
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (e: MessageEvent<{ type: string; id?: string }>) => {
    if (e.data?.type === 'who') bc.postMessage({ type: 'here', id: e.data.id, signedIn: isSignedIn() });
    if (e.data?.type === 'updating' && !isSignedIn()) navigator.serviceWorker?.addEventListener('controllerchange', () => location.reload(), { once: true });
  };
}

/** Use the waiting version now. Returns why not, or null when the page is about to reload into the new version. */
export async function applyNewerVersion(wait = 500): Promise<string | null> {
  if (!updater) return 'The new version is not ready yet. Close every ClinBridge window and open it again.';
  if (typeof BroadcastChannel !== 'undefined') {
    const bc = new BroadcastChannel(CHANNEL);
    const id = Math.random().toString(36).slice(2);
    const busy = await new Promise<boolean>((done) => {
      let any = false;
      bc.onmessage = (e: MessageEvent<{ type: string; id?: string; signedIn?: boolean }>) => { if (e.data?.type === 'here' && e.data.id === id && e.data.signedIn) any = true; };
      bc.postMessage({ type: 'who', id });
      setTimeout(() => done(any), wait);
    });
    if (busy) { bc.close(); return 'Someone is signed in in another ClinBridge window. Lock or close that window first, so nothing typed is lost.'; }
    bc.postMessage({ type: 'updating' });
    bc.close();
  }
  await updater(true);
  return null;
}

export const useNewerVersion = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => newer);

/** True when every file of the app is stored in this browser. A service worker only becomes active after that. */
export function useOfflineReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let on = true;
    void navigator.serviceWorker?.ready.then(() => { if (on) setReady(true); });
    return () => { on = false; };
  }, []);
  return ready;
}
