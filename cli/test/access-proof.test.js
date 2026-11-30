/**
 * The burn access proof must match the web app's (src/lib/accessProof.test.ts uses the same
 * vector), or a paste made by one client cannot be burned by the other.
 * Run: node test/access-proof.test.js
 */

import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { deriveAccessProof, keyFromBase64url, passwordKeyBytes } from '../src/crypto.js';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'; // bytes 0..31

let failed = 0;
async function test(name, fn) {
	try {
		await fn();
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL ${name}\n       ${err.message}`);
	}
}

console.log('cloakbin access proof tests\n');

await test('matches the fixed vector shared with the web app', async () => {
	assert.deepEqual(await deriveAccessProof(keyFromBase64url(KEY)), {
		access: 'mo1E6PxHbyW4O64xuP1Ro1AIgvyZIz8D9bSDKMdOBtw',
		authHash: '9b70e55802e8e0a6980c2d75077a86c4e58a7132287c454d0078b631c2c3f3f2'
	});
});

await test('a password key gives the same proof as the reference HKDF', async () => {
	const raw = await passwordKeyBytes('pw 263', 'F8Yk8HxKPThlqZUnfPiOLg==');
	const access = Buffer.from(hkdfSync('sha256', raw, Buffer.alloc(0), 'cloakbin access v1', 32));
	assert.deepEqual(await deriveAccessProof(raw), {
		access: access.toString('base64url'),
		authHash: createHash('sha256').update(access).digest('hex')
	});
});

if (failed) {
	console.error(`\n${failed} failed`);
	process.exit(1);
}
