import { describe, expect, it } from 'vitest';

import {
	decrypt,
	decryptPasswordPaste,
	deriveKeyFromPassword,
	encrypt,
	generateSalt
} from './crypto';

// Fixed pastes, generated once with password PASSWORD:
// WEB_100K by the web app's crypto before #261 (PBKDF2 100,000 rounds),
// CLI_600K by cli/src/crypto.js encrypt (PBKDF2 600,000 rounds).
const PASSWORD = 'correct horse 261';
const WEB_100K = {
	salt: 'SFOSaCkcUAJYUyDg192+Og==',
	content:
		'Q0IBBI7Yis4bJci1x0BTPfuAqxwMG8lQ67SLpHgmgGKWtCuFKEcAGg7zt1HnvSPkevv7fSAJ2xuacGbBCUgA5NOjb8OFYM0ghQtiw6mCxj6OaR0qgUMCuSUafDy18rFJ',
	plaintext: 'CloakBin #261 fixture: web paste, 100k rounds'
};
const CLI_600K = {
	salt: 'F8Yk8HxKPThlqZUnfPiOLg==',
	content:
		'Q0IBM5vNN7duQ9I2YEOBSWcFdQwQ73Dp9TOk9tJj4R5gWmsPdZh6jvsWFROuXl0gHUz1jSk1G8pECeJmslFGtGBPJF5dfOkheWTKhTUcgKTfOsdGR6eL/+/fXiyYIlqZ',
	plaintext: 'CloakBin #261 fixture: CLI paste, 600k rounds'
};

const pbkdf2Key = async (
	password: string,
	saltBase64: string,
	iterations: number
): Promise<CryptoKey> => {
	const material = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(password),
		'PBKDF2',
		false,
		['deriveKey']
	);
	return crypto.subtle.deriveKey(
		{
			name: 'PBKDF2',
			salt: Uint8Array.from(atob(saltBase64), (c) => c.charCodeAt(0)),
			iterations,
			hash: 'SHA-256'
		},
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['decrypt']
	);
};

describe('password pastes use the CLI PBKDF2 rounds (#261)', () => {
	it('derives keys with 600,000 rounds by default, so a CLI paste opens', async () => {
		const key = await deriveKeyFromPassword(PASSWORD, CLI_600K.salt);
		expect(await decrypt(CLI_600K.content, key)).toBe(CLI_600K.plaintext);
	});

	it('opens a 600k paste made by the CLI', async () => {
		expect(await decryptPasswordPaste(CLI_600K.content, PASSWORD, CLI_600K.salt)).toBe(
			CLI_600K.plaintext
		);
	});

	it('still opens a 100k paste made by the web app before the fix', async () => {
		expect(await decryptPasswordPaste(WEB_100K.content, PASSWORD, WEB_100K.salt)).toBe(
			WEB_100K.plaintext
		);
	});

	it('rejects a wrong password after trying both round counts', async () => {
		await expect(
			decryptPasswordPaste(WEB_100K.content, 'wrong password', WEB_100K.salt)
		).rejects.toMatchObject({ name: 'OperationError' });
		await expect(
			decryptPasswordPaste(CLI_600K.content, 'wrong password', CLI_600K.salt)
		).rejects.toMatchObject({ name: 'OperationError' });
	});

	it('rejects a malformed salt instead of retrying', async () => {
		await expect(decryptPasswordPaste(CLI_600K.content, PASSWORD, '%%%')).rejects.toMatchObject({
			name: 'InvalidCharacterError'
		});
	});

	it('encrypts new pastes with a 600k key', async () => {
		const salt = generateSalt();
		const content = await encrypt('new web paste', await deriveKeyFromPassword(PASSWORD, salt));
		expect(await decrypt(content, await pbkdf2Key(PASSWORD, salt, 600_000))).toBe('new web paste');
	});
});
