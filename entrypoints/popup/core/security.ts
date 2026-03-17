import CryptoJS from 'crypto-js';

// Configuration
const ALGORITHM = 'AES';
// We use a predefined salt/iv structure matching standard crypto-js encoding
// PBKDF2 is built into crypto-js when deriving keys from passwords

export function encryptOriginal(fileBytes: Uint8Array, password: string): Uint8Array {
    // 1. Convert Uint8Array to CryptoJS WordArray
    const wordArray = CryptoJS.lib.WordArray.create(fileBytes as any);
    
    // 2. Encrypt using AES (CBC mode is default)
    const encrypted = CryptoJS.AES.encrypt(wordArray, password);
    
    // 3. The output string contains the salt and cipher text (OpenSSL compatible format)
    const encryptedString = encrypted.toString();
    
    // 4. Convert back to Uint8Array for storage/embedding
    const encoder = new TextEncoder();
    return encoder.encode(encryptedString);
}

export function decryptOriginal(encryptedBytes: Uint8Array, password: string): Uint8Array | null {
    try {
        // 1. Convert Uint8Array to string
        const decoder = new TextDecoder();
        const encryptedString = decoder.decode(encryptedBytes);
        
        // 2. Decrypt
        const decrypted = CryptoJS.AES.decrypt(encryptedString, password);
        
        // 3. Convert WordArray back to Uint8Array
        // CryptoJS WordArray contains words (32-bit integers) and sigBytes (useful bytes count)
        const words = decrypted.words;
        const sigBytes = decrypted.sigBytes;
        
        const result = new Uint8Array(sigBytes);
        for (let i = 0; i < sigBytes; i++) {
            const byte = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
            result[i] = byte;
        }
        
        return result;
    } catch (e) {
        console.error('Decryption failed', e);
        return null;
    }
}
