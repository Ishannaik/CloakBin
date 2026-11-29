// The burn access proof must be the same in the web app and the CLI, or a paste made by one
// cannot be burned by the other. Both test against this fixed vector, computed with Node's
// hkdfSync. The CLI side is cli/test/access-proof.test.js.
import { describe, expect, it } from 'vitest';
import { createHash, hkdfSync, pbkdf2Sync } from 'node:crypto';
import { base64ToKey, deriveAccessProof, deriveKeyFromPassword } from './crypto';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'; // bytes 0..31
const ACCESS = 'mo1E6PxHbyW4O64xuP1Ro1AIgvyZIz8D9bSDKMdOBtw';
const AUTH_HASH = '9b70e55802e8e0a6980c2d75077a86c4e58a7132287c454d0078b631c2c3f3f2';

function reference(rawKey: Buffer) {
	const access = Buffer.from(hkdfSync('sha256', rawKey, Buffer.alloc(0), 'cloakbin access v1', 32));
	return {
		access: access.toString('base64url'),
		authHash: createHash('sha256').update(access).digest('hex')
	};
}

describe('deriveAccessProof', () => {
	it('matches the fixed vector', async () => {
		expect(await deriveAccessProof(await base64ToKey(KEY))).toEqual({
			access: ACCESS,
			authHash: AUTH_HASH
		});
	});

	it('matches the reference for a password key', async () => {
		const salt = 'F8Yk8HxKPThlqZUnfPiOLg==';
		const raw = pbkdf2Sync('pw 263', Buffer.from(salt, 'base64'), 600_000, 32, 'sha256');
		expect(await deriveAccessProof(await deriveKeyFromPassword('pw 263', salt))).toEqual(
			reference(raw)
		);
	});

	it('a different key gives a different proof', async () => {
		const other = await deriveAccessProof(await base64ToKey('B' + KEY.slice(1)));
		expect(other.access).not.toBe(ACCESS);
	});
});
