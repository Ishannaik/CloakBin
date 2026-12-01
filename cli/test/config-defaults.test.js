import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDir } from '../src/auth.js';

const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const secret = 'PRIVATE_CONFIG_CONTENT';
let passed = 0;
let failed = 0;

async function server() {
	const posts = [];
	const http = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			res.setHeader('content-type', 'application/json');
			if (req.method === 'POST' && req.url === '/api/paste') {
				posts.push(JSON.parse(body));
				res.writeHead(201);
				res.end(JSON.stringify({ id: 'Config123', expiresAt: '2030-01-01T00:00:00Z' }));
			} else {
				// Self-hosted servers may not expose /api/config.
				res.writeHead(404);
				res.end('{}');
			}
		});
	});
	await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
	return {
		host: `http://127.0.0.1:${http.address().port}`,
		posts,
		close: () => new Promise((resolve) => http.close(resolve))
	};
}

const servers = [await server(), await server(), await server()];
const [configured, environment, explicit] = servers;

async function test(name, fn) {
	const root = await mkdtemp(join(tmpdir(), 'cloakbin-config-test-'));
	const env = { ...process.env, HOME: root, CLOAKBIN_CONFIG_DIR: join(root, 'config') };
	for (const key of ['CLOAKBIN_HOST', 'NODE_OPTIONS', 'APPDATA', 'XDG_CONFIG_HOME'])
		delete env[key];
	for (const srv of servers) srv.posts.length = 0;
	const guard = join(root, 'network-guard.mjs');
	// Baseline CLIs ignore config/env hosts; never let them reach the public service.
	await writeFile(
		guard,
		`const fetch = globalThis.fetch;
const allowed = new Set(${JSON.stringify(servers.map((srv) => srv.host))});
globalThis.fetch = (url, options) => {
  if (!allowed.has(new URL(url).origin)) throw new Error('test blocked non-local request');
  return fetch(url, options);
};\n`
	);
	const config = async (value, raw = false) => {
		await mkdir(configDir(env), { recursive: true });
		await writeFile(join(configDir(env), 'config.json'), raw ? value : JSON.stringify(value));
	};
	const run = (args = []) =>
		new Promise((resolve, reject) => {
			const child = spawn(process.execPath, ['--import', guard, cli, ...args], {
				env,
				stdio: ['pipe', 'pipe', 'pipe'],
				timeout: 4000
			});
			let stdout = '';
			let stderr = '';
			child.stdout.on('data', (chunk) => (stdout += chunk));
			child.stderr.on('data', (chunk) => (stderr += chunk));
			child.on('error', reject);
			child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
			child.stdin.on('error', () => {});
			child.stdin.end('config test plaintext');
		});
	try {
		await fn({ root, env, config, run });
		passed++;
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL ${name}\n       ${err.message}`);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function created(result, srv, expiry, burn) {
	assert.equal(result.signal, null, 'CLI must finish before the timeout');
	assert.equal(result.code, 0, result.stderr);
	assert.equal(srv.posts.length, 1, 'exactly one paste must be posted to the selected host');
	assert.equal(srv.posts[0].expiry, expiry);
	assert.equal(srv.posts[0].burnAfterRead ?? false, burn);
	assert.ok(srv.posts[0].content, 'POST must contain encrypted content');
	assert.ok(result.stdout.startsWith(`${srv.host}/p/Config123#`), result.stdout);
}

function configError(err) {
	assert.match(err.message, /config\.json/i);
	assert.ok(!err.message.includes(secret), 'config contents must not appear in errors');
	return true;
}

try {
	await test('config host, burn and expiry drive an actual POST', async ({ config, run }) => {
		await config({ host: configured.host, burn: true, expiry: '1h' });
		created(await run(), configured, '1h', true);
	});
	await test('CLOAKBIN_HOST takes precedence over config host', async ({ env, config, run }) => {
		await config({ host: configured.host });
		env.CLOAKBIN_HOST = environment.host;
		created(await run(), environment, '7d', false);
		assert.equal(configured.posts.length, 0);
	});
	await test('--host takes precedence over CLOAKBIN_HOST and config', async ({
		env,
		config,
		run
	}) => {
		await config({ host: configured.host });
		env.CLOAKBIN_HOST = environment.host;
		created(await run(['--host', explicit.host]), explicit, '7d', false);
		assert.equal(environment.posts.length + configured.posts.length, 0);
	});
	await test('--no-burn and --expiry override config create defaults', async ({ config, run }) => {
		await config({ burn: true, expiry: '1h' });
		created(
			await run(['--host', explicit.host, '--no-burn', '--expiry', '24h']),
			explicit,
			'24h',
			false
		);
	});
	await test('without config creates use 7d and do not burn', async ({ run }) => {
		created(await run(['--host', explicit.host]), explicit, '7d', false);
	});
	await test('JSON create receipts reflect config defaults and per-command overrides', async ({
		config,
		run
	}) => {
		await config({ host: configured.host, burn: true, expiry: '1h' });
		for (const [args, burn] of [
			[[], true],
			[['--no-burn'], false]
		]) {
			const result = await run(['--json', ...args]);
			assert.equal(result.code, 0, result.stderr);
			assert.equal(result.stderr, '');
			const receipt = JSON.parse(result.stdout);
			assert.deepEqual(receipt, {
				url: receipt.url,
				id: 'Config123',
				expiresAt: '2030-01-01T00:00:00Z',
				burn
			});
			assert.match(receipt.url, new RegExp(`^${configured.host}/p/Config123#[A-Za-z0-9_-]+$`));
			assert.equal(configured.posts.at(-1).burnAfterRead ?? false, burn);
		}
	});
	await test('XDG config directory is shared with auth', async ({ root, env, config, run }) => {
		delete env.CLOAKBIN_CONFIG_DIR;
		env.XDG_CONFIG_HOME = join(root, 'xdg');
		await config({ host: configured.host, burn: true, expiry: '1h' });
		created(await run(), configured, '1h', true);
	});
	for (const [name, value] of [
		['malformed JSON', `{"private":"${secret}",`],
		['wrong-typed burn', JSON.stringify({ burn: secret })],
		['invalid host', JSON.stringify({ host: `ftp://${secret}` })],
		['invalid expiry', JSON.stringify({ expiry: secret })]
	]) {
		await test(`${name} fails even with an overriding --host`, async ({ config, run }) => {
			await config(value, true);
			const result = await run(['--host', explicit.host]);
			assert.equal(result.signal, null);
			assert.notEqual(result.code, 0, 'invalid config must fail');
			configError(new Error(result.stderr));
			assert.equal(explicit.posts.length, 0, 'invalid config must fail before POST');
		});
	}
	await test('loadConfig returns an empty object for an absent file', async ({ env }) => {
		const { loadConfig } = await import('../src/config.js');
		assert.deepEqual(await loadConfig(env), {});
	});
	await test('loadConfig keeps only supported fields and allows unknown keys', async ({
		env,
		config
	}) => {
		const { loadConfig } = await import('../src/config.js');
		await config({ host: configured.host, burn: false, expiry: '2h30m', future: secret });
		assert.deepEqual(await loadConfig(env), {
			host: configured.host,
			burn: false,
			expiry: '2h30m'
		});
	});
	await test('loadConfig accepts an empty object', async ({ env, config }) => {
		const { loadConfig } = await import('../src/config.js');
		await config({});
		assert.deepEqual(await loadConfig(env), {});
	});
	for (const [name, value] of [
		['malformed JSON', `{"private":"${secret}",`],
		['null', 'null'],
		['array', '[]'],
		['string', JSON.stringify(secret)],
		['number', '7'],
		['boolean', 'false'],
		['host type', '{"host":42}'],
		['burn type', '{"burn":"true"}'],
		['expiry type', '{"expiry":3600}'],
		['null field', '{"host":null}'],
		['host scheme', JSON.stringify({ host: `ftp://${secret}` })],
		['invalid host', JSON.stringify({ host: secret })],
		['invalid expiry', JSON.stringify({ expiry: secret })],
		['empty expiry', '{"expiry":""}']
	]) {
		await test(`loadConfig rejects ${name} without disclosing contents`, async ({
			env,
			config
		}) => {
			const { loadConfig } = await import('../src/config.js');
			await config(value, true);
			await assert.rejects(loadConfig(env), configError);
		});
	}
	await test('loadConfig reports read errors rather than silently using defaults', async ({
		env
	}) => {
		const { loadConfig } = await import('../src/config.js');
		await mkdir(join(configDir(env), 'config.json'), { recursive: true });
		await assert.rejects(loadConfig(env), (err) => {
			configError(err);
			assert.match(err.message, /read/i);
			return true;
		});
	});
} finally {
	await Promise.all(servers.map((srv) => srv.close()));
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
