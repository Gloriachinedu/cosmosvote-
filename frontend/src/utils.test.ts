import { describe, it, expect } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { isValidStellarAddress } from './utils';

describe('isValidStellarAddress', () => {
  it('returns true for a valid Ed25519 public key', () => {
    const publicKey = Keypair.random().publicKey();
    expect(isValidStellarAddress(publicKey)).toBe(true);
  });

  it('returns true for multiple randomly generated valid public keys', () => {
    for (let i = 0; i < 5; i++) {
      const publicKey = Keypair.random().publicKey();
      expect(isValidStellarAddress(publicKey)).toBe(true);
    }
  });

  it('returns false for an address with an invalid checksum', () => {
    const publicKey = Keypair.random().publicKey();
    // Mutate a character in the middle of the string while keeping length and prefix
    const mutatedChar = publicKey[10] === 'A' ? 'B' : 'A';
    const invalidChecksum = publicKey.slice(0, 10) + mutatedChar + publicKey.slice(11);
    expect(invalidChecksum).toHaveLength(56);
    expect(invalidChecksum.startsWith('G')).toBe(true);
    expect(isValidStellarAddress(invalidChecksum)).toBe(false);
  });

  it('returns false for a secret key (S... prefix)', () => {
    const secretKey = Keypair.random().secret();
    expect(secretKey.startsWith('S')).toBe(true);
    expect(isValidStellarAddress(secretKey)).toBe(false);
  });

  it('returns false for an arbitrary wrong prefix', () => {
    const publicKey = Keypair.random().publicKey();
    const wrongPrefix = 'X' + publicKey.slice(1);
    expect(isValidStellarAddress(wrongPrefix)).toBe(false);
  });

  it('returns false for an address with wrong length (too short)', () => {
    const publicKey = Keypair.random().publicKey();
    const tooShort = publicKey.slice(0, 55);
    expect(isValidStellarAddress(tooShort)).toBe(false);
  });

  it('returns false for an address with wrong length (too long)', () => {
    const publicKey = Keypair.random().publicKey();
    const tooLong = publicKey + 'A';
    expect(isValidStellarAddress(tooLong)).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isValidStellarAddress('')).toBe(false);
  });

  it('returns false for non-string inputs', () => {
    expect(isValidStellarAddress(null as unknown as string)).toBe(false);
    expect(isValidStellarAddress(undefined as unknown as string)).toBe(false);
    expect(isValidStellarAddress(12345 as unknown as string)).toBe(false);
    expect(isValidStellarAddress({} as unknown as string)).toBe(false);
  });

  it('returns false for a string that only has the correct prefix and length but invalid characters', () => {
    const fake = 'G' + '0'.repeat(55);
    expect(isValidStellarAddress(fake)).toBe(false);
  });
});