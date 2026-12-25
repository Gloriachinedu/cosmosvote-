import helmet from 'helmet';
import { FaucetClaimStore, createFaucetServer, readFaucetConfig } from './faucet';
import { isOriginAllowed } from './cors';
import { timingSafeCompare } from './secrets';

// Security headers applied to every faucet response, matching the notification
// service (backend/src/index.ts):
//   - Strict-Transport-Security: max-age=31536000; includeSubDomains
//   - X-Frame-Options: DENY
//   - X-Content-Type-Options: nosniff
//   - Referrer-Policy: strict-origin
// HSTS is only honored by browsers over HTTPS, so the faucet must be served
// behind a TLS-terminating proxy (or directly over HTTPS) in production.
const securityHeaders = helmet({
  hsts: { maxAge: 31536000, includeSubDomains: true },
  frameguard: { action: 'deny' },
  noSniff: true,
  referrerPolicy: { policy: 'strict-origin' },
});

let config;
try {
  config = readFaucetConfig(process.env);
} catch (err) {
  // Never log the underlying error details here: they may contain secret material.
  console.error('Failed to load faucet configuration. Check FAUCET_SECRET_KEY_FILE or secret store settings.');
  process.exit(1);
}
if (!config) throw new Error('Set FAUCET_ENABLED=true to start the faucet service.');

const port = Number(process.env.FAUCET_PORT ?? '3001');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('FAUCET_PORT must be a valid TCP port.');
}

// Log only which source the secret was loaded from, never the value itself.
if (config.secretSource) {
  console.info(`Faucet signing key loaded from source: ${config.secretSource}`);
}

const store = new FaucetClaimStore(config.databasePath);
const server = createFaucetServer(config, store);
server.use(securityHeaders);
server.listen(port, '0.0.0.0', () => {
  console.info(`Testnet token faucet listening on port ${port}`);
});

let shuttingDown = false;
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
