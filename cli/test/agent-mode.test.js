/** Real CLI receipts and non-interactive safety against a local encrypted-paste server. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encrypt } from '../src/crypto.js';

const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cloakbin-agent-'));
const plaintext = Buffer.from(`test-only-${randomBytes(24).toString('hex')}\n`);
const password = randomBytes(16).toString('hex');
const sha256 = createHash('sha256').update(plaintext).digest('hex');
const pastes = new Map();
let burns = 0;
let logins = 0;
let passed = 0;
let failed = 0;

for (const mode of ['normal', 'burn', 'password', 'password-burn']) {
	const enc = await encrypt(plaintext, mode.includes('password') ? { password } : {});
	pastes.set(mode, { enc, burn: mode.includes('burn'), password: mode.includes('password') });
}
const server = createServer((req, res) => {
	const send = (status, data) => {
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(data));
	};
	if (req.url === '/api/config') return send(404, {});
	if (req.url === '/api/auth/device/code') {
		logins++;
		return send(200, { device_code: 'test-device', user_code: 'ABCD2345', interval: 1 });
	}
	if (req.url === '/api/auth/device/token') return send(400, { error: 'authorization_pending' });
	const parts = req.url.split('/');
	const paste = pastes.get(parts[3]);
	if (!paste) return send(404, { error: 'Not found' });
	const burning = req.method === 'POST' && parts[4] === 'burn';
	if (burning) burns++;
	send(200, {
		content: paste.burn && !burning ? null : paste.enc.contentBase64,
		salt: paste.enc.saltBase64,
		hasPassword: paste.password,
		burnAfterRead: paste.burn
	});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = `http://127.0.0.1:${server.address().port}`;

const run = (args, { tty = '', timeout = 8000 } = {}) =>
	new Promise((resolve, reject) => {
		// Emulate each mixed-TTY case without opening a terminal or browser.
		const setup = `process.umask(0);${tty ? `process.${tty}.isTTY = true;` : ''}`;
		const child = spawn(
			process.execPath,
			['--import', `data:text/javascript,${encodeURIComponent(setup)}`, cli, ...args],
			{
				env: { ...process.env, CLOAKBIN_CONFIG_DIR: dir, CLOAKBIN_HOST: '' }
			}
		);
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, timeout);
		child.stdout.on('data', (chunk) => (stdout += chunk));
		child.stderr.on('data', (chunk) => (stderr += chunk));
		child.on('error', reject);
		child.on('close', (status) => {
			clearTimeout(timer);
			resolve({ status, stdout, stderr, timedOut });
		});
		child.stdin.end();
	});
const test = async (name, fn) => {
	try {
		await fn();
		passed++;
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL ${name}\n       ${err.message}`);
	}
};
const link = (mode) => {
	const key = pastes.get(mode).enc.keyBase64url;
	return `${host}/p/${mode}${key ? `#${key}` : ''}`;
};
const noPlaintext = (result) => {
	assert.equal(result.stdout.includes(plaintext.toString()), false, 'plaintext reached stdout');
	assert.equal(result.stderr.includes(plaintext.toString()), false, 'plaintext reached stderr');
	assert.equal(result.stderr.includes(password), false, 'password reached stderr');
};

try {
	for (const mode of pastes.keys()) {
		await test(`${mode}: private --save, exact receipt, no plaintext on either stream`, async () => {
			const saved = join(dir, `${mode}.out`);
			const args = ['get', link(mode), '--save', saved];
			if (mode.includes('burn')) args.push('--burn');
			if (mode.includes('password')) args.push('--password', password);
			const result = await run(args);
			noPlaintext(result);
			console.log(`    captured ${mode}: ${JSON.stringify(result)}`);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout, '');
			assert.deepEqual(readFileSync(saved), plaintext);
			assert.equal(statSync(saved).mode & 0o777, 0o600);
			assert.equal(
				result.stderr,
				`Saved to ${saved} (${plaintext.length} bytes, sha256 ${sha256.slice(0, 12)})\n`
			);
			assert.equal(
				readdirSync(dir).some((name) => name.endsWith('.tmp')),
				false
			);
		});
	}

	await test('--json --save reports full digest, not decrypted bytes', async () => {
		const saved = join(dir, 'receipt.out');
		const result = await run(['get', link('normal'), '--save', saved, '--json']);
		noPlaintext(result);
		console.log(`    captured json: ${JSON.stringify(result)}`);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout), { saved, bytes: plaintext.length, sha256 });
		assert.equal(result.stderr, '');
		assert.deepEqual(readFileSync(saved), plaintext);
		assert.equal(statSync(saved).mode & 0o777, 0o600);
	});

	await test('--force replaces existing file with private output', async () => {
		const saved = join(dir, 'force.out');
		writeFileSync(saved, 'old value', { mode: 0o644 });
		const result = await run(['get', link('normal'), '--save', saved, '--force']);
		noPlaintext(result);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(readFileSync(saved), plaintext);
		assert.equal(statSync(saved).mode & 0o777, 0o600);
	});

	await test('save failures and wrong/missing passwords never print plaintext', async () => {
		for (const [mode, args] of [
			['normal', ['--save', join(dir, 'missing', 'out')]],
			['password', ['--save', join(dir, 'no-password')]],
			['password', ['--save', join(dir, 'wrong-password'), '--password', 'incorrect']],
			['normal', ['--save=']]
		]) {
			const result = await run(['get', link(mode), ...args]);
			noPlaintext(result);
			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
		}
	});

	await test('config burn default never consents to consuming a paste', async () => {
		writeFileSync(join(dir, 'config.json'), JSON.stringify({ burn: true }));
		try {
			const before = burns;
			const result = await run(['get', link('burn'), '--save', join(dir, 'unconfirmed')]);
			noPlaintext(result);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /--burn/);
			assert.equal(burns, before);
		} finally {
			rmSync(join(dir, 'config.json'));
		}
	});

	await test('JSON errors include parser and save failures, with empty stdout', async () => {
		for (const args of [
			['--unknown', '--json'],
			['get', link('normal'), '--save=', '--json'],
			['get', link('normal'), '--save', join(dir, 'absent', 'out'), '--json'],
			['get', link('normal'), '--json']
		]) {
			const result = await run(args);
			noPlaintext(result);
			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
			const error = JSON.parse(result.stderr);
			assert.deepEqual(Object.keys(error), ['error']);
			assert.equal(typeof error.error, 'string');
		}
	});

	for (const tty of ['', 'stdin', 'stdout']) {
		await test(`non-TTY login refuses before approval polling (${tty || 'neither'} TTY)`, async () => {
			const before = logins;
			const result = await run(['login', '--host', host], { tty, timeout: 2000 });
			assert.equal(result.timedOut, false, 'login blocked waiting for approval');
			assert.equal(result.status, 1);
			assert.match(result.stderr, /interactive terminal/);
			assert.equal(logins, before);
		});
	}
} finally {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
