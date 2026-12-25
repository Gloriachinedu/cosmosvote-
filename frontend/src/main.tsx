import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './styles/motion.css';
import App from './App';
import { WalletProvider } from './WalletContext';
import { validateConfig } from './config';
import { ToastProvider } from './components/ToastContext';
import { FaucetPage } from './components/FaucetPage';
import { I18nProvider } from './i18n';

const SW_URL = '/sw.js';
const SW_REFRESH_MESSAGE = 'REFRESH_CACHES';

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;

  const register = () => {
    navigator.serviceWorker
      .register(SW_URL)
      .then((registration) => {
        // Check for updates on load and periodically while the app is open.
        registration.update().catch(() => {
          /* update checks are best-effort */
        });

        const checkForUpdate = () => {
          if (navigator.onLine) {
            registration.update().catch(() => {
              /* ignore */
            });
          }
        };
        window.setInterval(checkForUpdate, 60 * 60 * 1000);

        // If a new worker is waiting, activate it on the next navigation/refresh.
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              // New version available; ask the waiting worker to take over.
              installing.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
      })
      .catch(() => {
        /* service worker registration is non-critical */
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

function refreshCachesWhenOnline(): void {
  if (!('serviceWorker' in navigator)) return;

  const requestRefresh = () => {
    if (!navigator.onLine) return;
    navigator.serviceWorker.ready
      .then((registration) => {
        const target = registration.active ?? registration.waiting ?? registration.installing;
        target?.postMessage({ type: SW_REFRESH_MESSAGE });
      })
      .catch(() => {
        /* ignore */
      });
  };

  // Refresh caches on the next online session.
  window.addEventListener('online', requestRefresh);

  // If the app is loaded while already online, refresh stale caches from a
  // previous offline session.
  if (navigator.onLine) {
    requestRefresh();
  }
}

registerServiceWorker();
refreshCachesWhenOnline();

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

try {
  const isFaucetRoute = window.location.pathname.replace(/\/$/, '') === '/faucet';
  if (!isFaucetRoute) validateConfig();
  createRoot(root).render(
    <StrictMode>
      <I18nProvider>
        <ToastProvider>
          {isFaucetRoute ? <FaucetPage /> : <App />}
        </ToastProvider>
      </I18nProvider>
    </StrictMode>
  );
} catch (error) {
  root.innerHTML = `
    <div style="background: #fee2e2; color: #991b1b; padding: 1rem; border-bottom: 1px solid #f87171; text-align: center; font-family: system-ui, sans-serif;">
      <h3 style="margin: 0 0 0.5rem 0;">⚠️ Invalid Configuration</h3>
      <p style="margin: 0;">${(error as Error).message.replace(/\n/g, '<br/>')}</p>
    </div>
  `;
}