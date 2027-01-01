import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Encrypts provider API keys at rest with AES-256-GCM.
 * Format: v1:<iv hex>:<auth tag hex>:<ciphertext hex>
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('SecretBox requires a 32-byte key');
    this.key = key;
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error('Unsupported secret format');
    }
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const ciphertext = Buffer.from(parts[3], 'hex');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}

/**
 * Resolve the encryption key: an explicit key (env or test injection) wins; otherwise a
 * random key file is created next to the database with owner-only permissions.
 */
export function loadSecretBox(dataDir: string, explicitKey?: string): SecretBox {
  const provided = explicitKey ?? process.env.WRITER_ENCRYPTION_KEY;
  if (provided && provided.trim()) {
    return new SecretBox(createHash('sha256').update(provided.trim(), 'utf8').digest());
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const keyPath = join(dataDir, 'secret.key');
  if (!existsSync(keyPath)) {
    writeFileSync(keyPath, randomBytes(32).toString('hex'), { mode: 0o600 });
    try {
      chmodSync(keyPath, 0o600);
    } catch {
      // best effort on filesystems without POSIX permissions
    }
  }
  const hex = readFileSync(keyPath, 'utf8').trim();
  const key = /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : createHash('sha256').update(hex).digest();
  return new SecretBox(key);
}

export function maskKey(last4: string | null | undefined): string | null {
  if (!last4) return null;
  return `••••••••${last4}`;
}

export function last4(key: string): string {
  return key.slice(-4);
}
