// Installable desktop app (PWA): service-worker registration and the browser's install prompt.
import { createStore } from './state/store.ts';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const pwa = createStore({ canInstall: false, installed: false, offlineReady: false });
let deferred: InstallPromptEvent | null = null;

export function initPwa(): void {
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches;
  pwa.set({ installed: !!standalone });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // show our own INSTALL button instead of the mini-infobar
    deferred = e as InstallPromptEvent;
    pwa.set({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    pwa.set({ canInstall: false, installed: true });
  });
  // Only the production build is cached; in development the service worker would serve stale modules.
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => navigator.serviceWorker.ready.then(() => reg.active && pwa.set({ offlineReady: true })))
      .catch(() => undefined);
  }
}

export async function installApp(): Promise<void> {
  if (!deferred) return;
  await deferred.prompt();
  await deferred.userChoice;
  deferred = null;
  pwa.set({ canInstall: false });
}
