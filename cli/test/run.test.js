/**
 * cloakbin run: secrets reach the command's environment and never the CLI's own output.
 * Runs the real CLI against a local paste server.
 * Run: node test/run.test.js
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

	await test('--keep refuses a burn link without deleting it, and allows normal links', async () => {
		const link = await paste(secret, { burn: true, password: 'pw-test' });
		const before = fake.stats.burns;
		const refused = await run(['--keep', '-p', 'pw-test', '--env', `B=${link}`, ...touch]);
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
