import crypto from 'crypto';

/**
 * AES-256-GCM symmetric encryption service for short-lived serverless draft sessions.
 * Ensures sensitive fields (email, password, 2FA key) are NEVER stored in plaintext in Neon DB
 * even during the brief 1-5 minute window while a buyer completes the step-by-step form.
 */
export class CryptoService {
  private readonly key: Buffer;

  constructor(rawKey: string) {
    const trimmed = (rawKey || '').trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      this.key = Buffer.from(trimmed, 'hex');
    } else if (trimmed.length > 0) {
      this.key = crypto.createHash('sha256').update(trimmed, 'utf8').digest();
    } else {
      // Ephemeral fallback for local dev/testing without ENCRYPTION_KEY set
      this.key = crypto.createHash('sha256').update('gemini-order-bot-dev-only-key', 'utf8').digest();
    }
  }

  public encryptJson(data: Record<string, string>): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${authTag.toString('base64')}.${encrypted.toString('base64')}`;
  }

  public decryptJson(payload: string): Record<string, string> {
    if (!payload) return {};
    const parts = payload.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted payload format');
    }

    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const encrypted = Buffer.from(dataB64, 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Decrypted payload is not a JSON object');
    }
    return parsed as Record<string, string>;
  }
}
