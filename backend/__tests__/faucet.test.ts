import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Keypair } from '@stellar/stellar-sdk';
import {
  createFaucetServer,
  FaucetClaimStore,
  readFaucetConfig,
  resolveFaucetSecretKey,
  type FaucetConfig,
} from '../src/faucet';
import { timingSafeCompare } from '../src/secrets';

describe('timingSafeCompare', () => {
  it('returns true for equal strings', () => {
    expect(timingSafeCompare('super-secret-token', 'super-secret-token')).toBe(true);
  });

  it('returns false for unequal strings of the same length', () => {
    expect(timingSafeCompare('super-secret-token', 'super-secret-tokeN')).toBe(false);
  });

  it('returns false for unequal-length strings without throwing', () => {
    expect(() => timingSafeCompare('short', 'much-longer-secret')).not.toThrow();
    expect(timingSafeCompare('short', 'much-longer-secret')).toBe(false);
  });

  it('handles empty-string edge cases', () => {
    expect(timingSafeCompare('', '')).toBe(true);
    expect(timingSafeCompare('', 'non-empty')).toBe(false);
    expect(timingSafeCompare('non-empty', '')).toBe(false);
  });
});

describe('FaucetClaimStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cosmosvote-faucet-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('allows one claim and returns the cooldown expiry for duplicates', async () => {
    const store = new FaucetClaimStore(join(directory, 'claims.sqlite'));
    const now = 1_800_000_000_000;

    await expect(store.reserve('GTESTWALLET', now)).resolves.toBeNull();
    await expect(store.reserve('GTESTWALLET', now + 1)).resolves.toBe(now + 24 * 60 * 60 * 1000);
    store.close();
  });

  it('retains cooldowns across database reopen and expires them after 24 hours', async () => {
    const path = join(directory, 'claims.sqlite');
    const now = 1_800_000_000_000;
    const first = new FaucetClaimStore(path);
    await first.reserve('GTESTWALLET', now);
    first.close();

    const reopened = new FaucetClaimStore(path);
    await expect(reopened.reserve('GTESTWALLET', now + 10)).resolves.toBe(now + 24 * 60 * 60 * 1000);
    await expect(reopened.reserve('GTESTWALLET', now + 24 * 60 * 60 * 1000)).resolves.toBeNull();
    reopened.close();
  });

  it('releases a reservation when minting fails before submission', async () => {
    const store = new FaucetClaimStore(join(directory, 'claims.sqlite'));
    const now = 1_800_000_000_000;

    await store.reserve('GTESTWALLET', now);
    await store.release('GTESTWALLET', now);
    await expect(store.reserve('GTESTWALLET', now + 1)).resolves.toBeNull();
    store.close();
  });

  it('throws when the database path is unavailable', () => {
    const missingDirectory = join(directory, 'does-not-exist', 'nested', 'claims.sqlite');
    expect(() => new FaucetClaimStore(missingDirectory)).toThrow();
  });
});

describe('faucet secret resolution', () => {
  const secret = Keypair.random().secret();
  let directory: string;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cosmosvote-faucet-secret-'));
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads and trims the key from FAUCET_SECRET_KEY_FILE', () => {
    const path = join(directory, 'faucet.key');
    writeFileSync(path, `  ${secret}\n`);

    expect(resolveFaucetSecretKey({ FAUCET_SECRET_KEY_FILE: path })).toBe(secret);
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to FAUCET_SECRET_KEY with exactly one deprecation warning', () => {
    expect(resolveFaucetSecretKey({ FAUCET_SECRET_KEY: secret })).toBe(secret);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/deprecat/i);
    expect(warn.mock.calls[0][0]).not.toContain(secret);
  });

  it('throws when multiple sources are configured without leaking the secret', () => {
    const path = join(directory, 'faucet.key');
    writeFileSync(path, secret);

    let error: unknown;
    try {
      resolveFaucetSecretKey({ FAUCET_SECRET_KEY_FILE: path, FAUCET_SECRET_KEY: secret });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
  });

  it('throws when no source is configured', () => {
    expect(() => resolveFaucetSecretKey({})).toThrow(/FAUCET_SECRET_KEY_FILE/);
  });

  it('reads a file-based config and fails when the file is missing', () => {
    const path = join(directory, 'faucet.key');
    writeFileSync(path, secret);
    const env = {
      FAUCET_SECRET_KEY_FILE: path,
      FAUCET_ALLOWED_ORIGIN: 'https://app.example',
      FAUCET_DATABASE_PATH: join(directory, 'claims.sqlite'),
      FAUCET_TOKEN_CONTRACT_ID: 'C'.repeat(56),
      FAUCET_RPC_URL: 'https://soroban-testnet.stellar.org',
    };

    const config = readFaucetConfig(env);
    expect(config.adminSecretKey).toBe(secret);

    let error: unknown;
    try {
      readFaucetConfig({ ...env, FAUCET_SECRET_KEY_FILE: join(directory, 'missing.key') });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
  });

  it('reads FAUCET_CLAIM_AMOUNT as a positive integer and defaults when unset', () => {
    const path = join(directory, 'faucet.key');
    writeFileSync(path, secret);
    const env = {
      FAUCET_SECRET_KEY_FILE: path,
      FAUCET_ALLOWED_ORIGIN: 'https://app.example',
      FAUCET_DATABASE_PATH: join(directory, 'claims.sqlite'),
      FAUCET_TOKEN_CONTRACT_ID: 'C'.repeat(56),
      FAUCET_RPC_URL: 'https://soroban-testnet.stellar.org',
    };

    expect(readFaucetConfig(env).amount).toBe(1_000_000_000n);
    expect(readFaucetConfig({ ...env, FAUCET_CLAIM_AMOUNT: '2500000000' }).amount).toBe(2_500_000_000n);
  });

  it.each(['0', '-5', '1.5', 'abc', ''])('rejects invalid FAUCET_CLAIM_AMOUNT value %p', value => {
    const path = join(directory, 'faucet.key');
    writeFileSync(path, secret);
    const env = {
      FAUCET_SECRET_KEY_FILE: path,
      FAUCET_ALLOWED_ORIGIN: 'https://app.example',
      FAUCET_DATABASE_PATH: join(directory, 'claims.sqlite'),
      FAUCET_TOKEN_CONTRACT_ID: 'C'.repeat(56),
      FAUCET_RPC_URL: 'https://soroban-testnet.stellar.org',
      FAUCET_CLAIM_AMOUNT: value,
    };

    expect(() => readFaucetConfig(env)).toThrow(/FAUCET_CLAIM_AMOUNT/);
  });
});

describe('faucet endpoint', () => {
  let directory: string;
  let store: FaucetClaimStore;
  let server: ReturnType<typeof createFaucetServer>;
  let baseUrl: string;
  const mint = jest.fn(async () => 'a'.repeat(64));
  const config: FaucetConfig = {
    allowedOrigin: 'https://app.example',
    databasePath: ':memory:',
    tokenContractId: 'C'.repeat(56),
    adminSecretKey: 'not-used-by-mock',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    amount: 1_000_000_000n,
    tokenDecimals: 7,
  };

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cosmosvote-faucet-api-'));
    store = new FaucetClaimStore(join(directory, 'claims.sqlite'));
    mint.mockClear();
    server = createFaucetServer(config, store, mint);
    await new Promise<void>(resolve => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('mints once and returns the amount and Stellar Expert transaction link', async () => {
    const address = Keypair.random().publicKey();
    const request = () => fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: config.allowedOrigin },
      body: JSON.stringify({ address }),
    });

    const response = await request();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      amount: '100',
      symbol: 'VOTE',
      transactionHash: 'a'.repeat(64),
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${'a'.repeat(64)}`,
    });

    const duplicate = await request();
    expect(duplicate.status).toBe(429);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('rejects a cross-origin request before minting', async () => {
    const response = await fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
      body: JSON.stringify({ address: Keypair.random().publicKey() }),
    });

    expect(response.status).toBe(403);
    expect(mint).not.toHaveBeenCalled();
  });

  it('applies required security headers to successful and error responses', async () => {
    const assertSecurityHeaders = (response: Response) => {
      const hsts = response.headers.get('strict-transport-security') ?? '';
      expect(hsts).toContain('max-age=31536000');
      expect(hsts).toContain('includeSubDomains');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('referrer-policy')).toBe('strict-origin');
    };

    const success = await fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: config.allowedOrigin },
      body: JSON.stringify({ address: Keypair.random().publicKey() }),
    });
    expect(success.status).toBe(200);
    assertSecurityHeaders(success);

    const error = await fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
      body: JSON.stringify({ address: Keypair.random().publicKey() }),
    });
    expect(error.status).toBe(403);
    assertSecurityHeaders(error);
  });

  it('handles 50 concurrent claims without SQLITE_BUSY errors', async () => {
    const addresses = Array.from({ length: 50 }, () => Keypair.random().publicKey());

    const responses = await Promise.all(addresses.map(address => fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: config.allowedOrigin },
      body: JSON.stringify({ address }),
    })));

    const bodies = await Promise.all(responses.map(response => response.text()));
    for (const response of responses) {
      expect(response.status).toBeLessThan(500);
    }
    for (const body of bodies) {
      expect(body).not.toMatch(/SQLITE_BUSY/i);
    }
    expect(mint).toHaveBeenCalledTimes(50);
  });
});

describe('faucet configurable claim amount', () => {
  let directory: string;
  let store: FaucetClaimStore;
  let server: ReturnType<typeof createFaucetServer>;
  let baseUrl: string;
  const mint = jest.fn(async () => 'b'.repeat(64));

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cosmosvote-faucet-amount-'));
    store = new FaucetClaimStore(join(directory, 'claims.sqlite'));
    mint.mockClear();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('uses the amount configured via FAUCET_CLAIM_AMOUNT in the mint transaction', async () => {
    const secret = Keypair.random().secret();
    const keyPath = join(directory, 'faucet.key');
    writeFileSync(keyPath, secret);

    const config = readFaucetConfig({
      FAUCET_SECRET_KEY_FILE: keyPath,
      FAUCET_ALLOWED_ORIGIN: 'https://app.example',
      FAUCET_DATABASE_PATH: join(directory, 'claims.sqlite'),
      FAUCET_TOKEN_CONTRACT_ID: 'C'.repeat(56),
      FAUCET_RPC_URL: 'https://soroban-testnet.stellar.org',
      FAUCET_CLAIM_AMOUNT: '2500000000',
    });
    expect(config.amount).toBe(2_500_000_000n);

    server = createFaucetServer(config, store, mint);
    await new Promise<void>(resolve => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const response = await fetch(`${baseUrl}/api/faucet/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: config.allowedOrigin },
      body: JSON.stringify({ address: Keypair.random().publicKey() }),
    });

    expect(response.status).toBe(200);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(mint).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ amount: 2_500_000_000n }),
    );
  });
});