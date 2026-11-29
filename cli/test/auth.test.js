/**
 * cloakbin login / whoami / logout, and which requests carry the login.
 * Runs the real CLI against a small local fake server. No network.
 * Run: node test/auth.test.js
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	authHeader,
	deviceLogin,
	formatSize,
	loadToken,
	removeToken,
	saveToken,
	tokenOrigin
} from '../src/auth.js';
import { encrypt } from '../src/crypto.js';

const cliPath = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const TOKEN = 'tok_' + 'a'.repeat(28);
let passed = 0;
let failed = 0;

/** @typedef {{ method?: string, url?: string, auth: string | null }} SeenRequest */
/** @typedef {{ host: string, seen: SeenRequest[], close: () => void }} FakeServer */
/** @typedef {{ code: number, stdout: string, stderr: string }} CliResult */

/**
 * @param {string} name
 * @param {() => unknown} fn
 */
async function test(name, fn) {
	try {
		await fn();
		passed++;
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL ${name}`);
		console.error(`       ${err instanceof Error ? err.message : String(err)}`);
	}
}

/**
 * Fake CloakBin server. `outcome` is what the token endpoint answers after one pending poll:
 * 'approve' | 'deny'. `devicePlugin: false` makes /api/auth/device/code a 404 (self-hosted).
 * @param {{ outcome?: 'approve' | 'deny', devicePlugin?: boolean, paste?: string | null,
 *           redirectTo?: string | null, tokenRedirectTo?: string | null }} [options]
 * @returns {Promise<FakeServer>}
 */
function fakeServer({
	outcome = 'approve',
	devicePlugin = true,
	paste = null,
	redirectTo = null,
	tokenRedirectTo = null
} = {}) {
	/** @type {SeenRequest[]} */
	const seen = [];
	let polls = 0;
	let loggedOut = false;
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (/** @type {Buffer} */ c) => (body += c));
		req.on('end', () => {
			seen.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? null });
			/**
			 * @param {number} status
			 * @param {unknown} [data]
			 */
			const send = (status, data) => {
				res.writeHead(status, { 'content-type': 'application/json' });
				res.end(data === undefined ? '' : JSON.stringify(data));
			};
			const signedIn = req.headers.authorization === `Bearer ${TOKEN}` && !loggedOut;
			if (req.url === '/api/auth/device/code' && devicePlugin) {
				const base = `http://${req.headers.host}`;
				return send(200, {
					device_code: 'dev123',
					user_code: 'ABCD2345',
					verification_uri: `${base}/device`,
					// A hostile value: the CLI must not print or open it
					verification_uri_complete: `${base}/device?user_code=ABCD2345&calc.exe`,
					expires_in: 600,
					interval: 1
				});
			}
			if (req.url === '/api/auth/device/token' && tokenRedirectTo) {
				res.writeHead(307, { location: `${tokenRedirectTo}${req.url}` });
				return res.end();
			}
			if (req.url === '/api/auth/device/token') {
				/** @type {{ client_id: string, device_code: string }} */
				const j = JSON.parse(body);
				assert.equal(j.client_id, 'cloakbin-cli');
				assert.equal(j.device_code, 'dev123');
				if (polls++ === 0) return send(400, { error: 'authorization_pending' });
				if (outcome === 'deny') return send(400, { error: 'access_denied' });
				return send(200, { access_token: TOKEN, token_type: 'Bearer' });
			}
			if (req.url === '/api/cli/session' && req.method === 'GET') {
				if (!signedIn) return send(401, { error: 'Not signed in' });
				return send(200, { email: 'dev@example.com', plan: 'free', maxPasteBytes: 512000 });
			}
			if (req.url === '/api/cli/session' && req.method === 'DELETE') {
				if (!signedIn) return send(401, { error: 'Not signed in' });
				loggedOut = true;
				return send(204);
			}
			if (redirectTo) {
				res.writeHead(307, { location: `${redirectTo}${req.url}` });
				return res.end();
			}
			if (paste && req.url === '/api/paste/Paste123' && req.method === 'GET') {
				// Like the real server: an unknown or ended token is refused, not ignored
				if (req.headers.authorization && !signedIn) return send(401, { error: 'login ended' });
				return send(200, { id: 'Paste123', content: paste, burnAfterRead: false });
			}
			if (req.url === '/api/paste' && req.method === 'POST') {
				if (!signedIn) {
					return send(400, {
						error:
							'Content exceeds maximum size of 100 KB for anonymous users. Sign up for 500 KB.',
						requiresAuth: true
					});
				}
				return send(201, { id: 'Paste123' });
			}
			send(404, { error: 'Not found' });
		});
	});
	return new Promise((resolve) => {
		server.listen(0, '127.0.0.1', () => {
			const address = /** @type {import('node:net').AddressInfo} */ (server.address());
			const host = `http://127.0.0.1:${address.port}`;
			resolve({ host, seen, close: () => server.close() });
		});
	});
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} env
 * @param {string} [input]
 * @param {string} [cwd]
 * @returns {Promise<CliResult>}
 */
function cli(args, env, input, cwd) {
	return new Promise((resolve) => {
		const child = execFile(
			process.execPath,
			[cliPath, ...args],
			{ env: { ...process.env, ...env, NO_COLOR: '1' }, timeout: 20000, cwd },
			(err, stdout, stderr) =>
				resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
		);
		child.stdin?.end(input ?? '');
	});
}

async function run() {
	console.log('cloakbin auth tests\n');
	const dir = mkdtempSync(join(tmpdir(), 'cloakbin-auth-'));
	const env = { CLOAKBIN_CONFIG_DIR: join(dir, 'cfg') };

	try {
		await test('tokens go only to https servers or this machine', () => {
			assert.equal(tokenOrigin('https://cloakbin.com/'), 'https://cloakbin.com');
			assert.equal(tokenOrigin('http://localhost:5173'), 'http://localhost:5173');
			assert.equal(tokenOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
			assert.equal(tokenOrigin('http://cloakbin.com'), null);
			assert.equal(tokenOrigin('not a url'), null);
		});

		await test('a saved token is used only for its exact origin', () => {
			const e = { CLOAKBIN_CONFIG_DIR: join(dir, 'origin') };
			saveToken('https://paste.example.com', 'secret-token-value-123', e);
			assert.equal(loadToken('https://paste.example.com/', e), 'secret-token-value-123');
			assert.deepEqual(authHeader('https://paste.example.com', e), {
				Authorization: 'Bearer secret-token-value-123'
			});
			for (const other of [
				'http://paste.example.com',
				'https://paste.example.com:8443',
				'https://paste.example.com.evil.net',
				'https://example.com'
			]) {
				assert.equal(loadToken(other, e), null, other);
			}
			const mode = statSync(join(e.CLOAKBIN_CONFIG_DIR, 'credentials.json')).mode & 0o777;
			if (process.platform !== 'win32') assert.equal(mode, 0o600);
			assert.equal(removeToken('https://paste.example.com', e), true);
			assert.equal(loadToken('https://paste.example.com', e), null);
		});

		await test('refuses to log in over plain http to another machine', async () => {
			await assert.rejects(deviceLogin('http://cloakbin.com', { ua: 't', say: () => {} }), /https/);
		});

		await test('removing a login keeps a newer one saved meanwhile', () => {
			const e = { CLOAKBIN_CONFIG_DIR: join(dir, 'race') };
			saveToken('https://paste.example.com', 'newer-token-value-0000000', e);
			assert.equal(removeToken('https://paste.example.com', e, 'older-token-value-000000'), false);
			assert.equal(loadToken('https://paste.example.com', e), 'newer-token-value-0000000');
			assert.equal(removeToken('https://paste.example.com', e, 'newer-token-value-0000000'), true);
		});

		await test('formats size limits', () => {
			assert.equal(formatSize(512000), '500 KB');
			assert.equal(formatSize(10 * 1024 * 1024), '10 MB');
		});

		const srv = await fakeServer();
		try {
			await test('login waits for approval, then saves the token', async () => {
				const r = await cli(['login', '--host', srv.host, '--no-browser'], env);
				assert.equal(r.code, 0, r.stderr);
				assert.match(r.stderr, /Your code: ABCD-2345/);
				assert.match(r.stderr, /Approve it here: \S+\/device\?user_code=ABCD2345\n/);
				assert.doesNotMatch(r.stderr, /calc/);
				assert.match(r.stderr, /Signed in as dev@example\.com \(free, pastes up to 500 KB\)/);
				assert.equal(loadToken(srv.host, env), TOKEN);
			});

			await test('whoami prints the account', async () => {
				const r = await cli(['whoami', '--host', srv.host], env);
				assert.equal(r.code, 0, r.stderr);
				assert.equal(r.stdout, 'dev@example.com\n');
				assert.match(r.stderr, /Plan: free\. Pastes up to 500 KB\./);
			});

			await test('new pastes carry the login; --anon leaves it off', async () => {
				const signed = await cli(['--host', srv.host], env, 'hello');
				assert.equal(signed.code, 0, signed.stderr);
				assert.match(signed.stdout, /Paste123#/);
				const anon = await cli(['--host', srv.host, '--anon'], env, 'hello');
				assert.equal(anon.code, 1);
				assert.match(anon.stderr, /Sign in for a larger limit: cloakbin login/);
				assert.doesNotMatch(anon.stderr, /Sign up/);
				const creates = srv.seen.filter((s) => s.url === '/api/paste');
				assert.deepEqual(
					creates.map((s) => s.auth),
					[`Bearer ${TOKEN}`, null]
				);
			});

			await test('a file named like a command uploads when given as a path', async () => {
				const work = join(dir, 'work');
				mkdirSync(work);
				writeFileSync(join(work, 'login'), 'not a command');
				const r = await cli(['./login', '--host', srv.host], env, '', work);
				assert.equal(r.code, 0, r.stderr);
				assert.match(r.stdout, /Paste123#/);
			});

			await test('a file named "constructor" is a file, not a command', async () => {
				const work = join(dir, 'work2');
				mkdirSync(work);
				writeFileSync(join(work, 'constructor'), 'a file');
				const r = await cli(['constructor', '--host', srv.host], env, '', work);
				assert.equal(r.code, 0, r.stderr);
				assert.match(r.stdout, /Paste123#/);
			});

			await test('logout ends the session on the server and forgets it here', async () => {
				const r = await cli(['logout', '--host', srv.host], env);
				assert.equal(r.code, 0, r.stderr);
				assert.match(r.stderr, /Signed out\./);
				assert.ok(srv.seen.some((s) => s.method === 'DELETE' && s.auth === `Bearer ${TOKEN}`));
				assert.equal(loadToken(srv.host, env), null);
				const who = await cli(['whoami', '--host', srv.host], env);
				assert.match(who.stderr, /Not signed in/);
			});
		} finally {
			srv.close();
		}

		const other = await fakeServer();
		try {
			await test('a login for one server is never sent to another', async () => {
				saveToken('http://localhost:1', TOKEN, env);
				const r = await cli(['--host', other.host], env, 'hello');
				assert.equal(r.code, 1);
				assert.equal(other.seen.find((s) => s.url === '/api/paste').auth, null);
				removeToken('http://localhost:1', env);
			});
		} finally {
			other.close();
		}

		const { contentBase64, keyBase64url } = await encrypt('public text');
		const reader = await fakeServer({ paste: contentBase64 });
		try {
			await test('an ended login still lets you read a paste by its link', async () => {
				saveToken(reader.host, 'ended-token-value-0000000', env);
				const r = await cli(['get', `${reader.host}/p/Paste123#${keyBase64url}`], env);
				assert.equal(r.code, 0, r.stderr);
				assert.equal(r.stdout, 'public text');
				assert.match(r.stderr, /login has ended/);
				const reads = reader.seen.filter((s) => s.url === '/api/paste/Paste123');
				assert.deepEqual(
					reads.map((s) => s.auth),
					['Bearer ended-token-value-0000000', null]
				);
				removeToken(reader.host, env);
			});
		} finally {
			reader.close();
		}

		const target = await fakeServer();
		const bouncer = await fakeServer({ redirectTo: target.host.replace('127.0.0.1', 'localhost') });
		try {
			await test('a request with the login does not follow a redirect', async () => {
				saveToken(bouncer.host, TOKEN, env);
				const r = await cli(['--host', bouncer.host], env, 'hello');
				assert.equal(r.code, 1);
				assert.equal(target.seen.length, 0);
				removeToken(bouncer.host, env);
			});
		} finally {
			bouncer.close();
			target.close();
		}

		const sink = await fakeServer();
		const tokenBouncer = await fakeServer({
			tokenRedirectTo: sink.host.replace('127.0.0.1', 'localhost')
		});
		try {
			await test('polling never follows a redirect with the device code', async () => {
				const r = await cli(['login', '--host', tokenBouncer.host, '--no-browser'], env);
				assert.equal(r.code, 1);
				assert.equal(sink.seen.length, 0);
				assert.equal(loadToken(tokenBouncer.host, env), null);
			});
		} finally {
			tokenBouncer.close();
			sink.close();
		}

		const denied = await fakeServer({ outcome: 'deny' });
		try {
			await test('a denied login saves nothing', async () => {
				const r = await cli(['login', '--host', denied.host, '--no-browser'], env);
				assert.equal(r.code, 1);
				assert.match(r.stderr, /denied/);
				assert.equal(loadToken(denied.host, env), null);
			});
		} finally {
			denied.close();
		}

		const selfHosted = await fakeServer({ devicePlugin: false });
		try {
			await test('a server without accounts says so', async () => {
				const r = await cli(['login', '--host', selfHosted.host, '--no-browser'], env);
				assert.equal(r.code, 1);
				assert.match(r.stderr, /does not support signing in/);
			});
		} finally {
			selfHosted.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}

	console.log(`\n${passed} passed, ${failed} failed`);
	if (failed > 0) process.exit(1);
}

run();
