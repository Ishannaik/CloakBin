import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUCKETS, parseDuration, resolveExpiry } from '../src/duration.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cloakbin.js');
const names = ['10m', '30m', '1h', '24h', '7d', '30d'];
const buckets = names.map((name) => ({ name, ms: parseDuration(name) }));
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

async function fixture(config, fn) {
	const dir = mkdtempSync(join(tmpdir(), 'cloakbin-expiry-'));
	const requests = [];
	const timers = new Set();
	let cancelled = false;
	const server = http.createServer(async (req, res) => {
		const entry = { method: req.method, url: req.url, headers: req.headers };
		requests.push(entry);
		if (req.url === '/api/config') {
			if (config.disconnect) return req.socket.destroy();
			if (config.configStream) {
				res.on('close', () => {
					cancelled = true;
				});
				res.writeHead(200, config.contentLength ? { 'Content-Length': config.contentLength } : {});
				res.write(config.raw);
				return;
			}
			if (config.streaming) {
				res.on('close', () => {
					cancelled = true;
				});
				res.writeHead(500);
				res.write('unending error response');
				return;
			}
			const send = () => {
				res.writeHead(config.status ?? 200, {
					'Content-Type': 'application/json',
					...(config.redirect ? { Location: '/redirect' } : {})
				});
				res.end(config.raw ?? JSON.stringify(config.body ?? { expiries: names }));
			};
			if (config.delay) {
				const timer = setTimeout(send, config.delay);
				timers.add(timer);
			} else send();
			return;
		}
		if (req.method === 'POST' && req.url === '/api/paste') {
			let body = '';
			for await (const chunk of req) body += chunk;
			entry.body = JSON.parse(body);
			res.writeHead(201, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ id: 'expiry-test' }));
			return;
		}
		res.writeHead(404);
		res.end();
	});
	try {
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const host = `http://127.0.0.1:${server.address().port}`;
		writeFileSync(
			join(dir, 'credentials.json'),
			JSON.stringify({
				[host]: { token: 'local-test-token' }
			})
		);
		return await fn({ host, dir, requests, cancelled: () => cancelled });
	} finally {
		for (const timer of timers) clearTimeout(timer);
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		rmSync(dir, { recursive: true, force: true });
	}
}

function create(host, dir, expiry) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [cli, '-', '--host', host, '--expiry', expiry], {
			cwd: dir,
			env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, CLOAKBIN_CONFIG_DIR: dir }
		});
		let stderr = '';
		let stdout = '';
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, 8000);
		child.stderr.on('data', (chunk) => {
			stderr += chunk;
		});
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
		});
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (status) => {
			clearTimeout(timer);
			resolve({ status, stderr, stdout, timedOut });
		});
		child.stdin.end('expiry discovery test');
	});
}

async function checkCreate(config, input, expected, check = () => {}) {
	await fixture(config, async (f) => {
		const start = performance.now();
		const result = await create(f.host, f.dir, input);
		const elapsed = performance.now() - start;
		assert.equal(result.timedOut, false, 'CLI must finish within eight seconds');
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(
			f.requests.map((r) => `${r.method} ${r.url}`),
			['GET /api/config', 'POST /api/paste'],
			'discover config before uploading'
		);
		const [configRequest, upload] = f.requests;
		assert.equal(configRequest.headers.authorization, undefined);
		assert.equal(configRequest.headers.cookie, undefined);
		assert.match(configRequest.headers['user-agent'], /^cloakbin-cli\//);
		assert.equal(upload.headers.authorization, 'Bearer local-test-token');
		assert.equal(upload.body.expiry, expected);
		assert.match(result.stdout, /\/expiry-test#/);
		await check(f, elapsed);
	});
}

for (const [input, expected] of [
	['45m', '1h'],
	['11m', '30m'],
	['1y', '30d']
]) {
	await test(`CLI discovers server buckets: ${input} -> ${expected}`, () =>
		checkCreate({}, input, expected));
}

const fallbacks = [
	['404', { status: 404 }],
	['500', { status: 500 }],
	['non-200 success', { status: 201 }],
	['invalid JSON', { raw: '{' }],
	['missing field', { body: {} }],
	['bad field', { body: { expiries: '10m' } }],
	['non-string duration', { body: { expiries: [10] } }],
	['empty', { body: { expiries: [] } }],
	['duplicate', { body: { expiries: ['10m', '10m'] } }],
	['equivalent duplicate', { body: { expiries: ['60m', '1h'] } }],
	['out-of-order', { body: { expiries: ['1h', '10m'] } }],
	['zero duration', { body: { expiries: ['0m'] } }],
	['malformed duration', { body: { expiries: ['tomorrow'] } }],
	['overflow duration', { body: { expiries: [`${'9'.repeat(305)}w`] } }],
	['network disconnect', { disconnect: true }],
	['redirect not followed', { status: 302, redirect: true }]
];
for (const [name, config] of fallbacks) {
	await test(`CLI falls back on ${name}`, () => checkCreate(config, '11m', '1h'));
}
await test('non-200 response body is cancelled', () =>
	checkCreate({ streaming: true }, '11m', '1h', (f) => assert.equal(f.cancelled(), true)));
await test('oversized valid config falls back to built-in buckets', () =>
	checkCreate(
		{ raw: JSON.stringify({ expiries: names, padding: 'x'.repeat(16 * 1024) }) },
		'11m',
		'1h'
	));
await test('config exactly at the byte limit still discovers buckets', () =>
	checkCreate({ raw: JSON.stringify({ expiries: names }).padEnd(16 * 1024) }, '11m', '30m'));
for (const [name, config] of [
	['declared oversized body', { contentLength: 16 * 1024 + 1, raw: '{}' }],
	['chunked oversized body', { raw: JSON.stringify({ expiries: names }).padEnd(16 * 1024 + 1) }],
	[
		'multibyte oversized body',
		{ raw: JSON.stringify({ expiries: names, padding: 'é'.repeat(9000) }) }
	]
]) {
	await test(`${name} is cancelled without waiting for discovery timeout`, () =>
		checkCreate({ ...config, configStream: true }, '11m', '1h', (f, elapsed) => {
			assert.equal(f.cancelled(), true);
			assert.ok(elapsed < 4000, `body limit must abort before timeout, elapsed ${elapsed}ms`);
		}));
}
await test('five-second discovery timeout falls back within a bounded run', () =>
	checkCreate({ delay: 6500 }, '11m', '1h', (_f, elapsed) => {
		assert.ok(elapsed >= 4800 && elapsed < 7500, `elapsed ${elapsed}ms`);
	}));

await test('resolveExpiry accepts server buckets and legacy 1y input', () => {
	assert.deepEqual(resolveExpiry('11m', buckets), {
		bucket: '30m',
		requestedMs: 660_000,
		snapped: true,
		capped: false
	});
	assert.deepEqual(resolveExpiry('1y', buckets), {
		bucket: '30d',
		requestedMs: 31_536_000_000,
		snapped: true,
		capped: true
	});
	assert.deepEqual(resolveExpiry('30m', buckets), {
		bucket: '30m',
		requestedMs: 1_800_000,
		snapped: false,
		capped: false
	});
	for (const b of BUCKETS) {
		assert.deepEqual(resolveExpiry(b.name), {
			bucket: b.name,
			requestedMs: b.ms,
			snapped: false,
			capped: false
		});
	}
});
await test('parseDuration rejects finite numbers whose milliseconds overflow', () => {
	assert.equal(parseDuration(`${'9'.repeat(305)}w`), null);
	assert.equal(resolveExpiry(`${'9'.repeat(305)}w`), null);
});
await test('discovery returns parsed buckets including exact legacy 1y', async () => {
	const moduleUrl = new URL('../src/server-config.js', import.meta.url);
	assert.ok(existsSync(moduleUrl), 'server config discovery implementation must exist');
	const { discoverExpiryBuckets } = await import(moduleUrl);
	await fixture({ body: { expiries: [...names, '1y'] } }, async ({ host }) => {
		assert.deepEqual(await discoverExpiryBuckets(host, 'expiry-test'), [
			...buckets,
			{ name: '1y', ms: 31_536_000_000 }
		]);
	});
	await fixture({ body: { expiries: ['1Y'] } }, async ({ host }) => {
		assert.deepEqual(await discoverExpiryBuckets(host, 'expiry-test'), BUCKETS);
	});
});

if (failed) process.exitCode = 1;
