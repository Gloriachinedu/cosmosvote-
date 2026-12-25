/**
 * Vite configuration for CosmosVote frontend.
 *
 * Issue #31: added cspNoncePlugin() for production builds.
 * The plugin injects a per-build nonce into every inline script/style tag
 * and embeds a <meta name="csp-nonce"> tag so the server-side edge function
 * (Lambda@Edge / CloudFront Function) can echo it in the CSP response header,
 * eliminating the need for 'unsafe-inline' in script-src for production.
 *
 * See docs/frontend-csp.md for the full production deployment guide.
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import { VitePWA } from 'vite-plugin-pwa';
import { cspNoncePlugin } from './vite-plugin-csp-nonce';

// ── CSP values ────────────────────────────────────────────────────────────────

/**
 * Development CSP (served by Vite dev server).
 * Allows 'unsafe-eval' for HMR and a ws:// WebSocket for live reload.
 * 'unsafe-inline' is allowed for styles only (React inline style props).
 */
const DEV_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  // HMR requires eval
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' http://localhost:3001 https://soroban-testnet.stellar.org https://soroban-mainnet.stellar.org ws://localhost:5173",
].join('; ');

/**
 * Production CSP header template.
 * 'unsafe-inline' is intentionally absent from both script-src and style-src.
 * The server must replace the placeholder with the actual nonce from
 * <meta name="csp-nonce"> before setting the header.
 *
 * Issue #392: style-src now uses 'nonce-{{NONCE}}' instead of 'unsafe-inline'.
 * Dynamically injected <style> tags (CSS-in-JS, Vite HMR in preview builds)
 * receive the same per-build nonce via the runtime patch installed by
 * cspNoncePlugin(), so they satisfy style-src without 'unsafe-inline'.
 * The dev CSP below keeps 'unsafe-inline' because HMR requires it.
 *
 * This value is NOT used directly by Vite — it is here for documentation and
 * for the Terraform / Lambda@Edge configuration to reference.
 *
 * Stellar SDK workers: the Stellar SDK spawns Web Workers from blob: URLs.
 * worker-src blob: permits this without unsafe-inline in script-src.
 */
export const PRODUCTION_CSP_TEMPLATE = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  // Replace {{NONCE}} with the actual nonce at request time
  "script-src 'self' 'nonce-{{NONCE}}'",
  "style-src 'self' 'nonce-{{NONCE}}'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  // Stellar SDK Web Workers run from blob: URLs
  "worker-src blob:",
  "connect-src 'self' https://soroban-testnet.stellar.org https://soroban-mainnet.stellar.org",
  // CSP violation reporting endpoint (configure via VITE_CSP_REPORT_URI)
  "report-uri /api/csp-report",
].join('; ');

// ── Vite config ───────────────────────────────────────────────────────────────

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // Inject per-build nonce in production only (Issue #31).
    // Issue #392: the plugin also installs a runtime patch that applies the
    // nonce to dynamically injected <style> tags, so style-src can drop
    // 'unsafe-inline' in production.
    ...(mode === 'production' ? [cspNoncePlugin()] : []),
    // Issue #594: PWA service worker + offline fallback.
    // - Generates sw.js at the site root so its default scope covers the whole app.
    // - Serves public/offline.html for navigation requests when the network is down.
    // - Precaches the app shell and caches recently loaded proposal API responses
    //   for offline read access; caches are invalidated on the next online session.
    VitePWA({
      registerType: 'autoUpdate',
      // public/offline.html is copied verbatim into dist/ by Vite; it is also
      // precached below so it is available without a network round-trip.
      includeAssets: ['offline.html', 'manifest.json'],
      manifest: false, // manifest.json lives in public/ and is already linked
      workbox: {
        // Serve the offline fallback for navigation requests (SPA routes).
        navigateFallback: '/offline.html',
        navigateFallbackAllowlist: [/^(?!\/(api|assets)\/).*/],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
        globIgnores: ['**/stats.html'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            // Recently loaded proposals: network-first so fresh data wins when
            // online, falling back to the cache when offline.
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/api/proposals') ||
              url.pathname.startsWith('/api/governance'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'proposals-cache',
              networkTimeoutSeconds: 5,
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
    // Bundle analysis (Issue #396): `vite build --report` writes dist/stats.html
    ...(process.argv.includes('--report')
      ? [
          visualizer({
            filename: 'dist/stats.html',
            gzipSize: true,
            brotliSize: true,
            template: 'treemap',
          }),
        ]
      : []),
  ],

  server: {
    port: 5173,
    headers: {
      'Content-Security-Policy': DEV_CSP,
    },
  },

  build: {
    outDir: 'dist',
    // public/ (manifest.json, offline.html, icons) is copied to dist/ as-is.
    publicDir: 'public',
    sourcemap: true,
    rollupOptions: {
      output: {
        // Issue #396: keep the lazily-loaded tab components in their own chunks
        // so the initial bundle stays small and the split is visible in the
        // bundle analysis report.
        manualChunks(id) {
          if (id.includes('GovernanceAnalytics')) {
            return 'governance-analytics';
          }
          if (id.includes('DelegationPanel')) {
            return 'delegation-panel';
          }
          if (id.includes('node_modules')) {
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },

  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
}));
