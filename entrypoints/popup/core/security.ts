import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-cbc';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 16;
const SALT_LENGTH = 16;
const ITERATIONS = 100000;

/**
 * Encrypts a buffer using AES-256-CBC and PBKDF2 derived keys.
 */
export function encryptBuffer(buffer: Uint8Array, password: string): Uint8Array {
    const salt = randomBytes(SALT_LENGTH);
    const iv = randomBytes(IV_LENGTH);
    const key = pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, 'sha256');

    const cipher = createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);

    // Prepend salt and iv so we can use them for decryption
    return new Uint8Array(Buffer.concat([salt, iv, encrypted]));
}

/**
 * Decrypts a buffer using AES-256-CBC and PBKDF2 derived keys.
 */
export function decryptBuffer(encryptedBuffer: Uint8Array, password: string): Uint8Array {
    const buf = Buffer.from(encryptedBuffer);

    const salt = buf.subarray(0, SALT_LENGTH);
    const iv = buf.subarray(SALT_LENGTH, SALT_LENGTH + IV_LENGTH);
    const data = buf.subarray(SALT_LENGTH + IV_LENGTH);

    const key = pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, 'sha256');

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    return new Uint8Array(Buffer.concat([decipher.update(data), decipher.final()]));
}
