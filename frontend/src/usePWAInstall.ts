import { useEffect, useRef, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Number of days a user dismissal of the install prompt is remembered. */
const DISMISSAL_SUPPRESS_DAYS = 7;
const DISMISSAL_KEY = 'cosmosvote:pwa-dismiss-until';

// NOTE: Installability (and therefore the `beforeinstallprompt` event) depends on
// manifest.json declaring 192x192, 512x512 and maskable icons. Those icons are
// provided by the manifest; no icon gating is needed here. Dismissal suppression
// only hides the banner for DISMISSAL_SUPPRESS_DAYS and never blocks installs.

function isSuppressed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(DISMISSAL_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && Date.now() < until;
  } catch {
    return false;
  }
}

function suppressForDays(days: number): void {
  if (typeof window === 'undefined') return;
  try {
    const until = Date.now() + days * 24 * 60 * 60 * 1000;
    window.localStorage.setItem(DISMISSAL_KEY, String(until));
  } catch {
    // localStorage may be unavailable (private mode) — fail silently.
  }
}

export interface PWAInstallState {
  canInstall: boolean;
  install: () => void;
  dismiss: () => void;
  /** True once a service worker is registered and controlling the page. */
  offlineReady: boolean;
  /** True when the browser reports no network connection. */
  isOffline: boolean;
  /** Ask the active service worker to check for an updated version. */
  checkForUpdate: () => void;
}

export function usePWAInstall(): PWAInstallState {
  const [canInstall, setCanInstall] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const promptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);

  // Re-evaluate suppression on mount so a previously-hidden banner can reappear
  // once the 7-day window expires.
  useEffect(() => {
    if (isSuppressed()) return;
    const handler = (e: Event) => {
      e.preventDefault();
      promptRef.current = e as BeforeInstallPromptEvent;
      setCanInstall(true);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // Register the offline service worker (if supported) and track its state so
  // the UI can tell users when offline read access is available. Registration
  // failures are non-fatal: installability still works without a service worker.
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    let cancelled = false;

    const markReady = () => {
      if (!cancelled) setOfflineReady(true);
    };

    if (navigator.serviceWorker.controller) markReady();

    navigator.serviceWorker.addEventListener('controllerchange', markReady);

    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        if (cancelled) return;
        registrationRef.current = registration;
        if (registration.active) markReady();
        // Check for a newer worker on each online session so stale caches are
        // invalidated and replaced.
        registration.update().catch(() => {
          // Update checks can fail offline; ignore.
        });
      })
      .catch(() => {
        // Service workers may be unavailable (insecure context, private mode).
      });

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', markReady);
    };
  }, []);

  // Track connectivity so the offline fallback can be surfaced in the UI.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const goOnline = () => {
      setIsOffline(false);
      registrationRef.current?.update().catch(() => {
        // Ignore update failures.
      });
    };
    const goOffline = () => setIsOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const checkForUpdate = () => {
    registrationRef.current?.update().catch(() => {
      // Ignore update failures.
    });
  };
======

<<<<<<< SEARCH
  return { canInstall, install, dismiss };
}
=======
  return { canInstall, install, dismiss, offlineReady, isOffline, checkForUpdate };
}

  const install = () => {
    if (!promptRef.current) return;
    promptRef.current.prompt();
    promptRef.current.userChoice.then(() => {
      promptRef.current = null;
      setCanInstall(false);
    });
  };

  // Dismissing the banner suppresses the prompt for 7 days (stored in localStorage).
  const dismiss = () => {
    suppressForDays(DISMISSAL_SUPPRESS_DAYS);
    setCanInstall(false);
  };

  return { canInstall, install, dismiss };
}
