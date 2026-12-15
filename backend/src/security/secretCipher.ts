import crypto from 'node:crypto';

export class AesGcmSecretCipher {
  private readonly key: Buffer;

  constructor(hexKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(hexKey)) {
      throw new Error('ENCRYPTION_KEY must contain exactly 64 hexadecimal characters.');
    }
    this.key = Buffer.from(hexKey, 'hex');
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
  }

  decrypt(ciphertext: string): string {
    const [ivText, tagText, encryptedText] = ciphertext.split('.');
    if (!ivText || !tagText || encryptedText === undefined) throw new Error('Encrypted secret is malformed.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
