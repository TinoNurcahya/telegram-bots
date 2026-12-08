import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { CryptoService } from '../src/services/crypto.service.js';
import { escapeHtml, formatRupiah, isValidEmail, maskSecret } from '../src/utils/format.js';

describe('CryptoService (AES-256-GCM)', () => {
  const validHexKey = crypto.randomBytes(32).toString('hex');

  it('encrypts and decrypts credential payloads accurately with random IVs', () => {
    const svc = new CryptoService(validHexKey);
    const data = {
      email: 'buyer@gmail.com',
      password: 'SuperSecret!Password123',
      '2fa': 'JBSWY3DPEHPK3PXP',
    };

    const cipher1 = svc.encryptJson(data);
    const cipher2 = svc.encryptJson(data);

    expect(cipher1).not.toBe(cipher2);
    expect(cipher1).not.toContain('buyer@gmail.com');
    expect(cipher1).not.toContain('SuperSecret');

    expect(svc.decryptJson(cipher1)).toEqual(data);
    expect(svc.decryptJson(cipher2)).toEqual(data);
  });

  it('fails decryption with wrong encryption key or tampered ciphertext', () => {
    const svc1 = new CryptoService(validHexKey);
    const svc2 = new CryptoService(crypto.randomBytes(32).toString('hex'));

    const encrypted = svc1.encryptJson({ password: 'abc' });
    expect(() => svc2.decryptJson(encrypted)).toThrow();

    const parts = encrypted.split('.');
    parts[2] = Buffer.from('tampered_data').toString('base64');
    expect(() => svc1.decryptJson(parts.join('.'))).toThrow();
  });

  it('masks secrets and validates emails & HTML escaping safely', () => {
    expect(maskSecret('mySecretPass123')).toMatch(/^my•+3$/);
    expect(maskSecret('ab')).toBe('••');
    expect(isValidEmail('user@gmail.com')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(escapeHtml('<script>&"test"')).toBe('&lt;script&gt;&amp;&quot;test&quot;');
    expect(formatRupiah(45000)).toBe('Rp 45.000');
  });
});
