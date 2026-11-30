// Installable desktop app (PWA): service-worker registration and the browser's install prompt.
import { createStore } from './state/store.ts';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const pwa = createStore({ canInstall: false, installed: false, offlineReady: false, helpOpen: false });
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

/** Which browser's own install menu to describe when no install prompt is available. */
export function browserKind(): 'edge' | 'chrome' | 'firefox' | 'safari' | 'other' {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

export async function installApp(): Promise<void> {
  // Browsers do not always offer the prompt (dismissed before, already installed, Firefox,
  // Safari…): then explain the browser's own install menu instead.
  if (!deferred) {
    pwa.set({ helpOpen: true });
    return;
  }
  await deferred.prompt();
  await deferred.userChoice;
  deferred = null;
  pwa.set({ canInstall: false });
}
