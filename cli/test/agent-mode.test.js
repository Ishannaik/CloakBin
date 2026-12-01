/** Real CLI receipts and non-interactive safety against a local encrypted-paste server. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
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
let polls = 0;
const token = `test-only-${randomBytes(24).toString('hex')}`;
let errorResponse;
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
		polls = 0;
		return send(200, {
			device_code: 'test-device',
			user_code: 'ABCD2345',
			expires_in: 60,
			interval: 1
		});
	}
	if (req.url === '/api/auth/device/token') {
		if (++polls === 1) return send(400, { error: 'authorization_pending' });
		return send(200, { access_token: token, token_type: 'Bearer' });
	}
	if (req.url === '/api/cli/session') {
		if (req.headers.authorization !== `Bearer ${token}`) return send(401, {});
		return send(200, { email: 'agent@example.test', plan: 'free', maxPasteBytes: 512000 });
	}
	const parts = req.url.split('/');
	const paste = pastes.get(parts[3]);
	if (!paste) return send(404, { error: 'Not found' });
	const burning = req.method === 'POST' && parts[4] === 'burn';
	if (burning) burns++;
	if (errorResponse && (errorResponse.mode !== 'burn' || burning)) {
		const response = errorResponse;
		res.on('close', () => (response.closed = true));
		res.writeHead(response.status, { 'Content-Type': 'application/json' });
		if (response.data) res.end(JSON.stringify(response.data));
		else res.flushHeaders();
		return;
	}
	send(200, {
		content: paste.burn && !burning ? null : paste.enc.contentBase64,
		salt: paste.enc.saltBase64,
		hasPassword: paste.password,
		burnAfterRead: paste.burn
	});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = `http://127.0.0.1:${server.address().port}`;

const run = (
	args,
	{ tty = '', stderrTty = false, keepStdinOpen = false, timeout = 8000, fsSetup = '' } = {}
) =>
	new Promise((resolve, reject) => {
		// Observe the OS boundary without allowing a real browser to launch during a regression.
		const setup = `
			import childProcess from 'node:child_process';
			import fs from 'node:fs';
			import { syncBuiltinESMExports } from 'node:module';
			childProcess.spawn = (command) => {
				process.stderr.write('Unexpected subprocess: ' + command + '\\n');
				throw new Error('Browser launch blocked by test');
			};
			${fsSetup}
			syncBuiltinESMExports();
			process.umask(0);
			${tty ? `process.${tty}.isTTY = true;` : ''}
			${stderrTty ? 'process.stderr.isTTY = true;' : ''}
		`;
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
			child.stdin.destroy();
			resolve({ status, stdout, stderr, timedOut });
		});
		if (!keepStdinOpen) child.stdin.end();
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
	for (const mode of ['missing', 'readonly', 'write-failure']) {
		await test(`${mode}: staging refuses without burning or leaving a temp file`, async () => {
			const destinationDir = join(dir, mode);
			if (mode !== 'missing') mkdirSync(destinationDir);
			if (mode === 'readonly') chmodSync(destinationDir, 0o500);
			const before = burns;
			try {
				const result = await run(
					['get', link('burn'), '--burn', '--save', join(destinationDir, 'out')],
					{
						fsSetup:
							mode === 'write-failure'
								? `
						fs.writeSync = fs.writeFileSync = () => { throw new Error('test staging write failure'); };
					`
								: ''
					}
				);
				noPlaintext(result);
				assert.equal(result.status, 1);
				assert.equal(result.stdout, '');
				assert.equal(burns - before, 0, 'staging failure must record zero burns');
				assert.match(result.stderr, /could not stage/);
				if (mode !== 'missing') assert.deepEqual(readdirSync(destinationDir), []);
			} finally {
				if (mode === 'readonly') chmodSync(destinationDir, 0o700);
			}
		});
	}

	await test('link fallback classifier includes EISDIR but not destination or I/O errors', async () => {
		const { canCopyAfterLinkError } = await import('../src/save.js');
		for (const code of ['EPERM', 'ENOTSUP', 'EXDEV', 'EISDIR']) {
			assert.equal(canCopyAfterLinkError({ code }), true, code);
		}
		for (const code of ['EEXIST', 'EACCES', 'EIO', undefined]) {
			assert.equal(canCopyAfterLinkError({ code }), false, code);
		}
	});

	await test('EISDIR falls back to a private exclusive destination after burn', async () => {
		const saved = join(dir, 'fat.out');
		const result = await run(['get', link('burn'), '--burn', '--save', saved], {
			fsSetup: `fs.linkSync = () => { throw Object.assign(new Error('test FAT link error'), { code: 'EISDIR' }); };`
		});
		noPlaintext(result);
		try {
			assert.equal(result.status, 0, result.stderr);
			assert.deepEqual(readFileSync(saved), plaintext);
			assert.equal(statSync(saved).mode & 0o777, 0o600);
		} finally {
			for (const name of readdirSync(dir).filter((name) => name.startsWith('fat.out.')))
				rmSync(join(dir, name));
		}
	});

	for (const mode of ['get', 'burn']) {
		for (const status of [401, 404, 410, 500]) {
			await test(`${mode} HTTP ${status}: unfinished error body is cancelled promptly`, async () => {
				errorResponse = { mode, status, closed: false };
				try {
					const result = await run(
						['get', link('burn'), '--burn', '--save', join(dir, 'error.out')],
						{ timeout: 2500 }
					);
					noPlaintext(result);
					assert.equal(result.timedOut, false, 'CLI waited for an unfinished error body');
					assert.equal(result.status, 1);
					assert.equal(result.stdout, '');
					assert.equal(errorResponse.closed, true);
					assert.equal(
						readdirSync(dir).some((name) => name.endsWith('.tmp')),
						false
					);
				} finally {
					server.closeAllConnections();
					errorResponse = undefined;
				}
			});
		}
	}

	for (const [status, data, message] of [
		[401, { attemptsLeft: 3 }, /3 tries left/],
		[410, { reason: 'tooManyAttempts' }, /deleted unread/]
	]) {
		await test(`burn HTTP ${status}: completed error details survive cancellation`, async () => {
			errorResponse = { mode: 'burn', status, data };
			try {
				const result = await run(['get', link('burn'), '--burn', '--save', join(dir, 'error.out')]);
				assert.equal(result.status, 1);
				assert.match(result.stderr, message);
				assert.equal(
					readdirSync(dir).some((name) => name.endsWith('.tmp')),
					false
				);
			} finally {
				errorResponse = undefined;
			}
		});
	}

	await test('parse errors do not treat consumed option values as JSON flags', async () => {
		for (const flag of ['-p', '--password', '-e', '--expiry', '--lang', '--host', '--save']) {
			const result = await run(['get', flag, '--json', '--unknown']);
			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
			assert.match(result.stderr, /^Error: /);
		}
		const standalone = await run(['get', '-p', '--json', '--unknown', '--json']);
		assert.equal(standalone.stderr, '{"error":"unknown flag --unknown"}\n');
	});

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

	await test('dangling save symlink is refused before burning', async () => {
		const saved = join(dir, 'dangling.out');
		symlinkSync(join(dir, 'missing-target'), saved);
		const before = burns;
		const result = await run(['get', link('burn'), '--burn', '--save', saved]);
		noPlaintext(result);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, '');
		assert.equal(burns, before, 'refused destination must not consume the paste');
		assert.match(result.stderr, /refusing to overwrite/);
	});

	for (const code of ['EPERM', 'ENOTSUP', 'EXDEV']) {
		await test(`${code}: save falls back to exclusive private creation after burn`, async () => {
			const saved = join(dir, `${code}.out`);
			const before = burns;
			const result = await run(['get', link('burn'), '--burn', '--save', saved], {
				fsSetup: `fs.linkSync = () => { throw Object.assign(new Error('test link failure'), { code: '${code}' }); };`
			});
			noPlaintext(result);
			assert.equal(burns, before + 1);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout, '');
			assert.deepEqual(readFileSync(saved), plaintext);
			assert.equal(statSync(saved).mode & 0o777, 0o600);
			assert.equal(
				readdirSync(dir).some((name) => name.endsWith('.tmp')),
				false
			);
		});
	}

	for (const mode of ['link', 'fallback', 'symlink-race', 'force']) {
		await test(`${mode}: failed publication retains private recovery bytes after burn`, async () => {
			const saved = join(dir, `failed-${mode}.out`);
			const target = join(dir, `target-${mode}`);
			writeFileSync(target, 'untouched');
			const args = ['get', link('burn'), '--burn', '--save', saved, '--json'];
			if (mode === 'force') args.push('--force');
			const before = burns;
			const result = await run(args, {
				fsSetup: `
					const open = fs.openSync;
					fs.openSync = (path, ...args) => {
						if (path === ${JSON.stringify(saved)} && ${mode === 'fallback'}) {
							throw Object.assign(new Error('test destination failure'), { code: 'EACCES' });
						}
						return open(path, ...args);
					};
					fs.linkSync = () => {
						${mode === 'symlink-race' ? `fs.symlinkSync(${JSON.stringify(target)}, ${JSON.stringify(saved)});` : ''}
						throw Object.assign(new Error('test link failure'), { code: '${mode === 'link' ? 'EIO' : 'EPERM'}' });
					};
					fs.renameSync = () => { throw new Error('test rename failure'); };
				`
			});
			noPlaintext(result);
			assert.equal(burns, before + 1);
			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
			const recovery = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
			assert.equal(recovery.length, 1, 'burned plaintext must remain recoverable');
			const tmp = join(dir, recovery[0]);
			assert.deepEqual(readFileSync(tmp), plaintext);
			assert.equal(statSync(tmp).mode & 0o777, 0o600);
			assert.ok(JSON.parse(result.stderr).error.includes(tmp), 'error must identify recovery file');
			assert.equal(readFileSync(target, 'utf8'), 'untouched');
			rmSync(tmp);
		});
	}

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

	await test('password values named --json do not enable JSON error output', async () => {
		for (const flag of ['-p', '--password']) {
			const result = await run(['get', flag, '--json']);
			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
			assert.equal(result.stderr, 'Error: usage: cloakbin get <url-or-id>\n');
		}
	});

	for (const tty of ['', 'stdin', 'stdout']) {
		await test(`non-TTY login polls without a browser (${tty || 'neither'} TTY)`, async () => {
			const before = logins;
			const result = await run(['login', '--host', host], { tty, stderrTty: true });
			assert.equal(result.timedOut, false, 'login did not finish after server approval');
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout, '');
			assert.match(result.stderr, /Your code: ABCD-2345/);
			assert.ok(result.stderr.includes(`Approve it here: ${host}/device?user_code=ABCD2345\n`));
			assert.match(result.stderr, /Signed in as agent@example\.test/);
			assert.doesNotMatch(result.stderr, /Unexpected subprocess:/);
			assert.equal(logins, before + 1);
			assert.equal(polls, 2);
		});
	}

	await test('piped login prints the link and completes without a browser or stdin input', async () => {
		const before = logins;
		const result = await run(['login', '--host', host], { keepStdinOpen: true });
		console.log(`    captured piped login: ${JSON.stringify(result)}`);
		assert.equal(result.timedOut, false, 'login waited for stdin instead of server approval');
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, '');
		assert.match(result.stderr, /Your code: ABCD-2345/);
		assert.ok(result.stderr.includes(`Approve it here: ${host}/device?user_code=ABCD2345\n`));
		assert.match(result.stderr, /Signed in as agent@example\.test/);
		assert.doesNotMatch(result.stderr, /Unexpected subprocess:/);
		assert.equal(logins, before + 1);
		assert.equal(polls, 2);
		const credentials = JSON.parse(readFileSync(join(dir, 'credentials.json'), 'utf8'));
		assert.equal(credentials[host].token, token);
	});
} finally {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
