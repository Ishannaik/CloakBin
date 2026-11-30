/**
 * CloakBin Crypto Utilities
 * Zero-knowledge encryption using Web Crypto API (AES-256-GCM)
 *
 * The key is generated client-side and stored in the URL fragment (#)
 * Server never sees the plaintext or the key
 *
 * Format versions:
 * - v0 (legacy): [IV: 12 bytes][ciphertext] - no compression
 * - v1: [magic: "CB"][version: 0x01][IV: 12 bytes][gzip compressed ciphertext]
 */

import { gzipSync, gunzipSync } from 'fflate';

// Magic header "CB" to identify new format pastes
const MAGIC_HEADER = new Uint8Array([0x43, 0x42]); // "CB"
const FORMAT_VERSION_COMPRESSED = 0x01;

/**
 * Convert Uint8Array to base64 string without stack overflow
 * Uses chunked approach to avoid exceeding call stack size with large data
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
	const CHUNK_SIZE = 0x8000; // 32KB chunks
	let result = '';
	for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
		const chunk = bytes.subarray(i, i + CHUNK_SIZE);
		result += String.fromCharCode.apply(null, chunk as unknown as number[]);
	}
	return btoa(result);
}

/**
 * Generate a random AES-256-GCM encryption key
 * This key is generated client-side and will be stored in the URL fragment
 *
 * @returns CryptoKey that can be used for encryption/decryption
 */
export async function generateKey(): Promise<CryptoKey> {
	return await crypto.subtle.generateKey(
		{
			name: 'AES-GCM',
			length: 256
		},
		true, // extractable: true (we need to export it to base64 for URL)
		['encrypt', 'decrypt']
	);
}

/**
 * Encrypt plaintext using AES-256-GCM with gzip compression
 * Format: [magic: "CB"][version: 0x01][IV: 12 bytes][encrypted gzip data]
 *
 * @param plaintext - The text to encrypt
 * @param key - The CryptoKey to use for encryption
 * @returns Base64-encoded string containing header + IV + ciphertext
 */
export async function encrypt(plaintext: string, key: CryptoKey): Promise<string> {
	// Generate a random 12-byte IV (Initialization Vector)
	const iv = crypto.getRandomValues(new Uint8Array(12));

	// Encode plaintext to bytes and compress with gzip
	const encoder = new TextEncoder();
	const uncompressed = encoder.encode(plaintext);
	const compressedData = gzipSync(uncompressed, { level: 6 }); // Level 6 = good balance of speed/ratio
	// Copy to new ArrayBuffer to satisfy TypeScript's strict BufferSource requirements
	const compressed = new Uint8Array(compressedData).buffer;

	// Encrypt the compressed data
	const ciphertext = await crypto.subtle.encrypt(
		{
			name: 'AES-GCM',
			iv: iv
		},
		key,
		compressed
	);

	// Concatenate: magic header + version + IV + ciphertext
	const combined = new Uint8Array(MAGIC_HEADER.length + 1 + iv.length + ciphertext.byteLength);
	let offset = 0;
	combined.set(MAGIC_HEADER, offset);
	offset += MAGIC_HEADER.length;
	combined[offset] = FORMAT_VERSION_COMPRESSED;
	offset += 1;
	combined.set(iv, offset);
	offset += iv.length;
	combined.set(new Uint8Array(ciphertext), offset);

	// Convert to base64 for storage (using chunked approach to avoid stack overflow)
	return uint8ArrayToBase64(combined);
}

/**
 * Check if data has the new format magic header "CB"
 */
function hasNewFormatHeader(data: Uint8Array): boolean {
	return (
		data.length >= MAGIC_HEADER.length && data[0] === MAGIC_HEADER[0] && data[1] === MAGIC_HEADER[1]
	);
}

/**
 * Decrypt ciphertext using AES-256-GCM
 * Supports both legacy (uncompressed) and new (compressed) formats
 *
 * @param ciphertext - Base64-encoded string containing IV + ciphertext
 * @param key - The CryptoKey to use for decryption
 * @returns Decrypted plaintext string
 */
export async function decrypt(ciphertext: string, key: CryptoKey): Promise<string> {
	// Decode base64 to bytes
	const combined = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));

	let iv: Uint8Array;
	let data: Uint8Array;
	let isCompressed = false;

	// Check for new format (magic header "CB")
	if (hasNewFormatHeader(combined)) {
		const version = combined[2];
		if (version === FORMAT_VERSION_COMPRESSED) {
			isCompressed = true;
			// New format: skip magic (2) + version (1), then IV (12), rest is ciphertext
			iv = combined.slice(3, 15);
			data = combined.slice(15);
		} else {
			throw new Error(`Unknown encryption format version: ${version}`);
		}
	} else {
		// Legacy format: IV (12 bytes) + ciphertext
		iv = combined.slice(0, 12);
		data = combined.slice(12);
	}

	// Decrypt the data (copy iv to new ArrayBuffer for TypeScript compatibility)
	const decrypted = await crypto.subtle.decrypt(
		{
			name: 'AES-GCM',
			iv: new Uint8Array(iv).buffer
		},
		key,
		new Uint8Array(data).buffer
	);

	// Decompress if needed, then decode to string
	const decoder = new TextDecoder();
	if (isCompressed) {
		const decompressed = gunzipSync(new Uint8Array(decrypted));
		return decoder.decode(decompressed);
	} else {
		return decoder.decode(decrypted);
	}
}

/**
 * Export CryptoKey to URL-safe base64 string
 * Uses base64url encoding (replaces + with -, / with _, removes =)
 *
 * @param key - The CryptoKey to export
 * @returns URL-safe base64 string representation of the key
 */
export async function keyToBase64(key: CryptoKey): Promise<string> {
	// Export the key as raw bytes
	const keyData = await crypto.subtle.exportKey('raw', key);

	// Convert to base64
	const keyArray = new Uint8Array(keyData);
	const base64 = btoa(String.fromCharCode(...keyArray));

	// Convert to URL-safe base64url format
	return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Import CryptoKey from URL-safe base64 string
 * Reverses the base64url encoding back to standard base64, then imports the key
 *
 * @param base64 - URL-safe base64 string representation of the key
 * @returns CryptoKey that can be used for encryption/decryption
 */
export async function base64ToKey(base64: string): Promise<CryptoKey> {
	// Convert from base64url to standard base64
	let standardBase64 = base64.replace(/-/g, '+').replace(/_/g, '/');

	// Add padding if needed
	const padding = (4 - (standardBase64.length % 4)) % 4;
	standardBase64 += '='.repeat(padding);

	// Decode base64 to bytes
	const keyData = Uint8Array.from(atob(standardBase64), (c) => c.charCodeAt(0));

	// Import the key
	return await crypto.subtle.importKey(
		'raw',
		keyData,
		{
			name: 'AES-GCM',
			length: 256
		},
		true, // extractable
		['encrypt', 'decrypt']
	);
}

/**
 * Generate random salt for PBKDF2 key derivation
 * @returns Base64-encoded salt string
 */
export function generateSalt(): string {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...salt));
}

// Same rounds as the CLI (cli/src/crypto.js), per current OWASP guidance for PBKDF2-SHA256
const PBKDF2_ITERATIONS = 600_000;
// Rounds the web app used before #261; password pastes made then still need them
const LEGACY_PBKDF2_ITERATIONS = 100_000;

/**
 * Derive encryption key from password using PBKDF2
 * This is used for password-protected pastes instead of random key generation
 *
 * @param password - User's password
 * @param saltBase64 - Base64-encoded salt
 * @param iterations - PBKDF2 rounds; defaults to the rounds used for new pastes
 * @returns CryptoKey for encryption/decryption
 */
export async function deriveKeyFromPassword(
	password: string,
	saltBase64: string,
	iterations: number = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
	// Decode salt from base64
	const salt = Uint8Array.from(atob(saltBase64), (c) => c.charCodeAt(0));

	// Import password as key material
	const encoder = new TextEncoder();
	const passwordKey = await crypto.subtle.importKey(
		'raw',
		encoder.encode(password),
		'PBKDF2',
		false,
		['deriveBits', 'deriveKey']
	);

	// Derive AES key from password
	return crypto.subtle.deriveKey(
		{
			name: 'PBKDF2',
			salt: salt,
			iterations,
			hash: 'SHA-256'
		},
		passwordKey,
		{ name: 'AES-GCM', length: 256 },
		true,
		['encrypt', 'decrypt']
	);
}

/**
 * Decrypt a password-protected paste.
 * Tries the current PBKDF2 rounds, then once the pre-#261 web rounds, so older web pastes keep opening.
 * A wrong password rejects with the AES-GCM OperationError after both attempts.
 *
 * @param ciphertext - Base64-encoded paste content
 * @param password - User's password
 * @param saltBase64 - Base64-encoded salt stored with the paste
 * @param currentKey - The password's key at the current rounds, if already derived
 * @returns Decrypted plaintext string
 */
export async function decryptPasswordPaste(
	ciphertext: string,
	password: string,
	saltBase64: string,
	currentKey?: CryptoKey
): Promise<string> {
	try {
		const key = currentKey ?? (await deriveKeyFromPassword(password, saltBase64));
		return await decrypt(ciphertext, key);
	} catch (error) {
		// Only an AES-GCM authentication failure means "maybe the old rounds"; anything else is a real error
		if (!(error instanceof DOMException && error.name === 'OperationError')) throw error;
		const legacyKey = await deriveKeyFromPassword(password, saltBase64, LEGACY_PBKDF2_ITERATIONS);
		return decrypt(ciphertext, legacyKey);
	}
}

/** HKDF label for the burn access proof. Changing it breaks every existing burn paste. */
const ACCESS_PROOF_INFO = 'cloakbin access v1';

export interface AccessProof {
	/** Sent to POST /api/paste/[id]/burn as { access }. base64url, 32 bytes. */
	access: string;
	/** Stored at create time. SHA-256 of the access bytes, lowercase hex. */
	authHash: string;
}

/**
 * Derive the burn access proof from a paste key.
 *
 * SECURITY: the proof shows the server that the reader holds the key, so a person who knows
 * only the paste ID cannot burn it. HKDF is one-way: the server, which sees the proof at
 * burn time, learns nothing about the key. The server stores only the proof's hash.
 *
 * Works for random keys and password-derived keys. Pass the same key that encrypts the paste.
 */
export async function deriveAccessProof(key: CryptoKey): Promise<AccessProof> {
	const raw = await crypto.subtle.exportKey('raw', key);
	const ikm = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits']);
	const access = new Uint8Array(
		await crypto.subtle.deriveBits(
			{
				name: 'HKDF',
				hash: 'SHA-256',
				salt: new Uint8Array(0),
				info: new TextEncoder().encode(ACCESS_PROOF_INFO)
			},
			ikm,
			256
		)
	);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', access));
	return {
		access: btoa(String.fromCharCode(...access))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=/g, ''),
		authHash: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
	};
}
