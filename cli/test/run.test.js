/**
 * cloakbin run: secrets reach the command's environment and never the CLI's own output.
 * Runs the real CLI against a local paste server.
 * Run: node test/run.test.js
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encrypt } from '../src/crypto.js';
import { createRedactor } from '../src/redact.js';
import { startFakeServer } from './fake-paste-server.js';

const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cloakbin-run-'));
const secret = `test-only-${randomBytes(16).toString('hex')}`;
const other = `test-only-${randomBytes(16).toString('hex')}`;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const fake = await startFakeServer();
// Random, so that secret scanners do not flag this file.
const password = randomBytes(9).toString('hex');
let passed = 0;
let failed = 0;
let n = 0;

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

/** Store a paste and return its link. */
const paste = async (text, opts = {}) => {
	const enc = await encrypt(Buffer.from(text), opts.password ? { password: opts.password } : {});
	let authHash = null;
	if (opts.burn) {
		const { deriveAccessProof, keyFromBase64url, passwordKeyBytes } =
			await import('../src/crypto.js');
		const key = opts.password
			? await passwordKeyBytes(opts.password, enc.saltBase64)
			: keyFromBase64url(enc.keyBase64url);
		authHash = (await deriveAccessProof(key)).authHash;
	}
	return fake.add(`p${++n}`, enc, { burn: !!opts.burn, authHash });
};

/** Run `cloakbin run ...` and collect both streams. */
const run = (args) =>
	new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [cli, 'run', ...args], {
			env: { ...process.env, CLOAKBIN_CONFIG_DIR: dir, CLOAKBIN_HOST: '' }
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
		child.stdout.on('data', (d) => (stdout += d));
		child.stderr.on('data', (d) => (stderr += d));
		child.on('error', reject);
		child.on('close', (status) => {
			clearTimeout(timer);
			resolve({ status, stdout, stderr });
		});
		child.stdin.end();
	});

/** A node one-liner as the command after --. */
const node = (code) => ['--', process.execPath, '-e', code];

const noSecret = (result, ...values) => {
	for (const v of values.length ? values : [secret]) {
		assert.equal(result.stdout.includes(v), false, 'secret reached stdout');
		assert.equal(result.stderr.includes(v), false, 'secret reached stderr');
	}
};

try {
	await test('env injection: the command sees the value, with one trailing newline removed', async () => {
		const link = await paste(`${secret}\n`);
		const link2 = await paste(`${other}\n\n`);
		const result = await run([
			'--env',
			`TOK=${link}`,
			`--env=TOK2=${link2}`,
			...node(
				`const h = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
				 console.log(h(process.env.TOK), h(process.env.TOK2))`
			)
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, `${sha(secret)} ${sha(`${other}\n`)}\n`);
		assert.equal(result.stderr, '');
		noSecret(result, secret, other);
	});

	await test('redaction: echoed secrets are replaced on stdout and stderr', async () => {
		const link = await paste(secret);
		const result = await run([
			'--env',
			`TOK=${link}`,
			...node(
				`console.log('before ' + process.env.TOK + ' after'); console.error('err:' + process.env.TOK)`
			)
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, 'before [cloakbin: redacted TOK] after\n');
		assert.equal(result.stderr, 'err:[cloakbin: redacted TOK]\n');
		noSecret(result);
	});

	await test('redaction: a secret split across two delayed writes is still replaced', async () => {
		const link = await paste(secret);
		const result = await run([
			'--env',
			`TOK=${link}`,
			...node(
				`const s = process.env.TOK; process.stdout.write('x' + s.slice(0, 9));
				 setTimeout(() => process.stdout.write(s.slice(9) + 'y\\n'), 200)`
			)
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, 'x[cloakbin: redacted TOK]y\n');
		noSecret(result);
	});

	await test('redactor holds back only a possible secret prefix', async () => {
		const r = createRedactor([{ name: 'A', value: 'abcdef' }]);
		assert.equal(r.push(Buffer.from('prompt> ')).toString(), 'prompt> ');
		assert.equal(r.push(Buffer.from('xxabc')).toString(), 'xx');
		assert.equal(r.push(Buffer.from('dzz')).toString(), 'abcdzz');
		assert.equal(r.push(Buffer.from('ab')).toString(), '');
		assert.equal(r.flush().toString(), 'ab');
	});

	/** Everything the redactor writes for the given chunks. */
	const redactAll = (secrets, chunks) => {
		const r = createRedactor(Object.entries(secrets).map(([name, value]) => ({ name, value })));
		return chunks.map((c) => r.push(Buffer.from(c)).toString()).join('') + r.flush().toString();
	};

	await test('redactor: a secret that starts with a shorter secret is hidden across chunks', () => {
		const long = `pre_${'x'.repeat(36)}`;
		const secrets = { PREFIX: 'pre_', TOKEN: long };
		const whole = redactAll(secrets, [`a ${long} b`]);
		assert.equal(whole, 'a [cloakbin: redacted TOKEN] b');
		for (let i = 1; i < long.length; i++) {
			assert.equal(redactAll(secrets, [`a ${long.slice(0, i)}`, `${long.slice(i)} b`]), whole);
		}
		// The longer secret never completes: the shorter one is still hidden, also at the end.
		assert.equal(redactAll(secrets, ['pre_', 'xx!']), '[cloakbin: redacted PREFIX]xx!');
		assert.equal(redactAll(secrets, ['pre_']), '[cloakbin: redacted PREFIX]');
	});

	await test('redactor: overlapping secrets are hidden as one region', () => {
		const secrets = { A: 'user:token_', B: 'token_abcd1234' };
		const text = 'x user:token_abcd1234 y';
		assert.equal(redactAll(secrets, [text]), 'x [cloakbin: redacted A] y');
		for (let i = 1; i < text.length; i++) {
			assert.equal(
				redactAll(secrets, [text.slice(0, i), text.slice(i)]),
				'x [cloakbin: redacted A] y'
			);
		}
		assert.equal(redactAll(secrets, [...text]), 'x [cloakbin: redacted A] y');
	});

	await test('redactor: random chunking never changes the result', () => {
		// A tiny alphabet makes overlaps, prefixes and repeats common.
		const pick = (n) => randomBytes(1)[0] % n;
		const word = (n) => Array.from({ length: 1 + pick(n) }, () => 'ab'[pick(2)]).join('');
		for (let round = 0; round < 3000; round++) {
			const secrets = { S: word(6), T: word(6) };
			const text = Array.from({ length: 24 }, () => 'abc'[pick(3)]).join('');
			// Reference: mark every byte of every match, then replace each marked region.
			const hidden = new Set();
			for (const value of Object.values(secrets)) {
				for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
					for (let i = 0; i < value.length; i++) hidden.add(at + i);
				}
			}
			const visible = [...text].filter((_, i) => !hidden.has(i)).join('');
			const chunks = [];
			for (let i = 0; i < text.length;) chunks.push(text.slice(i, (i += 1 + pick(5))));
			const out = redactAll(secrets, chunks);
			const seen = JSON.stringify({ secrets, chunks, out });
			assert.equal(out, redactAll(secrets, [text]), seen);
			assert.equal(out.replace(/\[cloakbin: redacted [ST]\]/g, ''), visible, seen);
		}
	});

	await test('--no-redact passes the command output through unchanged', async () => {
		const link = await paste(secret);
		const result = await run([
			'--env',
			`TOK=${link}`,
			'--no-redact',
			...node(`process.exit(process.env.TOK.length === ${secret.length} ? 0 : 3)`)
		]);
		assert.equal(result.status, 0, result.stderr);
	});

	await test('exit code passthrough, including death by signal', async () => {
		const link = await paste(secret);
		const code = await run(['--env', `TOK=${link}`, ...node('process.exit(42)')]);
		assert.equal(code.status, 42);
		noSecret(code);
		const killed = await run([
			'--env',
			`TOK=${link}`,
			...node(`process.kill(process.pid, 'SIGTERM')`)
		]);
		assert.equal(killed.status, 143);
	});

	const marker = join(dir, 'ran');
	const touch = node(`require('fs').writeFileSync(${JSON.stringify(marker)}, '')`);

	await test('fail closed: a wrong key, a missing paste or binary content starts nothing', async () => {
		const good = await paste(secret);
		const wrongKey = good.replace(/#.*/, `#${Buffer.alloc(32, 7).toString('base64url')}`);
		const missing = `${fake.host}/p/nope#${Buffer.alloc(32).toString('base64url')}`;
		const binary = fake.add(`p${++n}`, await encrypt(Buffer.from([0xff, 0x00, 0xfe])));
		for (const bad of [wrongKey, missing, binary]) {
			const result = await run(['--env', `GOOD=${good}`, '--env', `BAD=${bad}`, ...touch]);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /^Error: BAD: .*the command was not started\n$/);
			assert.equal(existsSync(marker), false, 'command ran');
			noSecret(result);
		}
	});

	await test('fail closed: a bad link is found before any burn link is consumed', async () => {
		const burn = await paste(secret, { burn: true });
		const before = fake.stats.burns;
		const result = await run([
			'--env',
			`B=${burn}`,
			'--env',
			`BAD=${fake.host}/p/nope#AAAA`,
			...touch
		]);
		assert.equal(result.status, 1);
		assert.equal(fake.stats.burns, before, 'burn link was consumed');
		assert.equal(existsSync(marker), false);
	});

	await test('invalid or repeated NAME values are refused before any request', async () => {
		const link = await paste(secret);
		const gets = fake.stats.gets;
		for (const name of ['1ABC', 'A-B', 'A B', '', 'X.Y', 'É']) {
			const result = await run(['--env', `${name}=${link}`, ...touch]);
			assert.equal(result.status, 1, name);
			assert.match(result.stderr, /invalid env var name|needs a link/);
			assert.equal(result.stderr.includes(link), false, 'link echoed in error');
		}
		const twice = await run(['--env', `A=${link}`, '--env', `A=${link}`, ...touch]);
		assert.match(twice.stderr, /given twice/);
		const noCommand = await run(['--env', `A=${link}`]);
		assert.match(noCommand.stderr, /needs a command/);
		assert.equal(fake.stats.gets, gets);
		assert.equal(existsSync(marker), false);
	});

	await test('burn links: read with a warning, then a re-run fails', async () => {
		const link = await paste(secret, { burn: true });
		const result = await run([
			'--env',
			`B=${link}`,
			...node(`process.exit(process.env.B === ${JSON.stringify(secret)} ? 0 : 3)`)
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stderr, /B came from a burn-after-read link.*Running this again will fail/);
		noSecret(result);
		const again = await run(['--env', `B=${link}`, ...touch]);
		assert.equal(again.status, 1);
		assert.equal(existsSync(marker), false);
	});

	await test('one burn link under two names is read once and reaches both', async () => {
		const link = await paste(secret, { burn: true });
		const before = fake.stats.burns;
		const result = await run([
			'--env',
			`A=${link}`,
			'--env',
			`B=${link}`,
			...node(`process.exit(process.env.A === process.env.B && process.env.B.length > 9 ? 0 : 3)`)
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(fake.stats.burns, before + 1);
		assert.match(result.stderr, /A, B came from a burn-after-read link/);
	});

	await test('one burn paste with two different keys is refused unread', async () => {
		const link = await paste(secret, { burn: true });
		const before = fake.stats.burns;
		const wrong = link.replace(/#.*/, `#${Buffer.alloc(32, 7).toString('base64url')}`);
		const result = await run(['--env', `A=${link}`, '--env', `B=${wrong}`, ...touch]);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /A and B name the same burn-after-read paste with different keys/);
		assert.equal(fake.stats.burns, before);
	});

	await test('--env without a name does not print the key', async () => {
		for (const spec of ['id1#KEYKEYKEY', `${fake.host}/p/id1#KEYKEYKEY`, 'id1#KEYKEYKEY=x']) {
			const result = await run(['--env', spec, ...touch]);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /NAME=<link>|invalid env var name/);
			assert.equal(result.stderr.includes('KEYKEY'), false, result.stderr);
		}
	});

	await test('a command that does not exist is found before a burn link is read', async () => {
		const link = await paste(secret, { burn: true });
		const before = fake.stats.burns;
		for (const command of ['cloakbin-no-such-cmd', './cloakbin-no-such-cmd', dir]) {
			const result = await run(['--env', `A=${link}`, '--', command]);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /could not start .*no burn-after-read link was used/);
		}
		assert.equal(fake.stats.burns, before);
	});

	// The two tests below start a shell script, so they need Linux or macOS.
	const unixTest = process.platform === 'win32' ? () => {} : test;
	await unixTest(
		'PATH from a paste: the command is still checked before a burn link is read',
		async () => {
			const burn = await paste(secret, { burn: true });
			const bin = join(dir, 'pastebin');
			mkdirSync(bin);
			writeFileSync(join(bin, 'hello-tool'), '#!/bin/sh\necho hello\n', { mode: 0o755 });
			const path = await paste(bin);
			const before = fake.stats.burns;
			const both = (link, command) =>
				run(['--env', `PATH=${link}`, '--env', `A=${burn}`, '--', command]);
			for (const command of ['/no/such/tool', 'cloakbin-no-such-cmd']) {
				const result = await both(path, command);
				assert.equal(result.status, 1);
				assert.match(result.stderr, /could not start .*no burn-after-read link was used/);
			}
			const burnPath = await paste(bin, { burn: true });
			const refused = await both(burnPath, 'hello-tool');
			assert.equal(refused.status, 1);
			assert.match(refused.stderr, /PATH is a burn-after-read link.*nothing was deleted/);
			assert.equal(fake.stats.burns, before);
			const ok = await both(path, 'hello-tool');
			assert.equal(ok.status, 0, ok.stderr);
			assert.equal(ok.stdout, 'hello\n');
		}
	);

	await unixTest('the command check follows the system rules for PATH', async () => {
		const { checkCommand } = await import('../src/run.js');
		// Without PATH, the system folders are searched.
		checkCommand('sh', {}, 'linux');
		assert.throws(() => checkCommand('cloakbin-no-such-cmd', {}, 'linux'), /command not found/);
		// Outside Windows a quote is an ordinary character in a folder name.
		const quoted = join(dir, 'a"b');
		mkdirSync(quoted);
		writeFileSync(join(quoted, 'quoted-tool'), '', { mode: 0o755 });
		checkCommand('quoted-tool', { PATH: quoted }, 'linux');
		// `..` is taken from where a symlink points, not from its name.
		const real = join(dir, 'real', 'deep');
		mkdirSync(real, { recursive: true });
		writeFileSync(join(dir, 'real', 'linked-tool'), '', { mode: 0o755 });
		symlinkSync(real, join(dir, 'alias'));
		checkCommand('linked-tool', { PATH: `${dir}/alias/..` }, 'linux');
	});

	// These run the Windows rules on any system. The real Windows spawn is not covered.
	await test('Windows: batch files are refused with the way to run them', async () => {
		const { checkCommand } = await import('../src/run.js');
		const bin = join(dir, 'winbin');
		mkdirSync(bin);
		for (const f of ['npm.cmd', 'npm', 'tool.exe', 'both.exe', 'both.cmd']) {
			writeFileSync(join(bin, f), '');
		}
		const env = { Path: bin };
		const check = (command) => checkCommand(command, env, 'win32');
		assert.throws(() => check('npm'), /npm is a batch file.*-- cmd \/c npm/);
		assert.throws(() => check('npm.cmd'), /batch file/);
		assert.throws(() => check(join(bin, 'NPM.CMD')), /batch file/);
		assert.throws(() => check('missing'), /could not start missing/);
		check('tool');
		check('tool.exe');
		check('both');
		check(join(bin, 'tool'));
	});

	await test('Windows: env names replace inherited ones in any case; doubles are refused', async () => {
		const { childEnv, parseArgs } = await import('../src/run.js');
		const values = new Map([['token', 'new']]);
		const parent = { TOKEN: 'old', Path: 'p' };
		assert.deepEqual(childEnv(parent, values, 'win32'), { Path: 'p', token: 'new' });
		assert.deepEqual(childEnv(parent, values, 'linux'), { ...parent, token: 'new' });
		const args = ['--env', 'a=id1#k', '--env', 'A=id2#k', '--', 'x'];
		assert.throws(() => parseArgs(args, 'win32'), /given twice/);
		assert.equal(parseArgs(args, 'linux').envs.length, 2);
	});

	await test('--keep refuses a burn link without deleting it, and allows normal links', async () => {
		const link = await paste(secret, { burn: true, password });
		const before = fake.stats.burns;
		const refused = await run(['--keep', '-p', password, '--env', `B=${link}`, ...touch]);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /--keep: B is a burn-after-read link; nothing was deleted/);
		assert.equal(fake.stats.burns, before);
		assert.ok(fake.pastes.has(link.split('/p/')[1]), 'burn paste was deleted');
		const normal = await run(['--keep', '--env', `A=${await paste(secret)}`, ...node('')]);
		assert.equal(normal.status, 0, normal.stderr);
	});

	await test('a command that cannot start exits 1 without showing the secret', async () => {
		const result = await run(['--env', `A=${await paste(secret)}`, '--', 'cloakbin-no-such-cmd']);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /could not start cloakbin-no-such-cmd/);
		noSecret(result);
	});
} finally {
	await fake.close();
	rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
