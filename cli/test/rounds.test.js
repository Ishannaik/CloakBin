/**
 * PBKDF2 round compatibility with web pastes (#261) — no network.
 * Run: node test/rounds.test.js
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decrypt } from '../src/crypto.js';

// Fixed pastes, generated once with password PASSWORD:
// WEB_100K by the web app's crypto before #261 (PBKDF2 100,000 rounds),
// CLI_600K by this CLI's encrypt (PBKDF2 600,000 rounds).
const PASSWORD = 'correct horse 261';
const WEB_100K = {
	saltBase64: 'SFOSaCkcUAJYUyDg192+Og==',
	content:
		'Q0IBBI7Yis4bJci1x0BTPfuAqxwMG8lQ67SLpHgmgGKWtCuFKEcAGg7zt1HnvSPkevv7fSAJ2xuacGbBCUgA5NOjb8OFYM0ghQtiw6mCxj6OaR0qgUMCuSUafDy18rFJ',
	plaintext: 'CloakBin #261 fixture: web paste, 100k rounds'
};
const CLI_600K = {
	saltBase64: 'F8Yk8HxKPThlqZUnfPiOLg==',
	content:
		'Q0IBM5vNN7duQ9I2YEOBSWcFdQwQ73Dp9TOk9tJj4R5gWmsPdZh6jvsWFROuXl0gHUz1jSk1G8pECeJmslFGtGBPJF5dfOkheWTKhTUcgKTfOsdGR6eL/+/fXiyYIlqZ',
	plaintext: 'CloakBin #261 fixture: CLI paste, 600k rounds'
};

test('opens a 100k password paste made by the web app', async () => {
	const out = await decrypt(WEB_100K.content, {
		password: PASSWORD,
		saltBase64: WEB_100K.saltBase64
	});
	assert.equal(out, WEB_100K.plaintext);
});

test('opens a 600k password paste made by the CLI', async () => {
	const out = await decrypt(CLI_600K.content, {
		password: PASSWORD,
		saltBase64: CLI_600K.saltBase64
	});
	assert.equal(out, CLI_600K.plaintext);
});

test('wrong password still fails with the decryption error', async () => {
	for (const paste of [WEB_100K, CLI_600K]) {
		await assert.rejects(
			decrypt(paste.content, { password: 'wrong password', saltBase64: paste.saltBase64 }),
			/decryption failed/
		);
	}
});
