/**
 * cloakbin mcp: start the real server as a child process, speak JSON-RPC over stdio, and check
 * that create -> read round-trips through a local paste server that only sees ciphertext.
 * Run: node test/mcp.test.js
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/server';
import { startFakeServer } from './fake-paste-server.js';

const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cloakbin-mcp-'));
const secret = `test-only-${randomBytes(16).toString('hex')}`;
const fake = await startFakeServer();
let passed = 0;
let failed = 0;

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

/** A JSON-RPC client over the child's stdin/stdout (one JSON message per line). */
function startMcp() {
	const child = spawn(process.execPath, [cli, 'mcp', '--host', fake.host], {
		env: { ...process.env, CLOAKBIN_CONFIG_DIR: dir, CLOAKBIN_HOST: '' }
	});
	let stdout = '';
	let stderr = '';
	const waiting = new Map();
	const stray = [];
	child.stderr.on('data', (d) => (stderr += d));
	child.stdout.on('data', (d) => {
		stdout += d;
		let nl;
		while ((nl = stdout.indexOf('\n')) !== -1) {
			const line = stdout.slice(0, nl);
			stdout = stdout.slice(nl + 1);
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				stray.push(line);
				continue;
			}
			waiting.get(msg.id)?.(msg);
			waiting.delete(msg.id);
		}
	});
	let nextId = 1;
	return {
		child,
		stray,
		get stderr() {
			return stderr;
		},
		request(method, params) {
			const id = nextId++;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`${method} timed out; ${stderr}`)), 8000);
				waiting.set(id, (msg) => {
					clearTimeout(timer);
					resolve(msg);
				});
				child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
			});
		},
		notify(method, params) {
			child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
		},
		async close() {
			child.stdin.end();
			const status = await new Promise((resolve) => child.on('close', resolve));
			return status;
		}
	};
}

const textOf = (msg) => msg.result.content.map((c) => c.text).join('');
const call = (mcp, name, args) => mcp.request('tools/call', { name, arguments: args });

const mcp = startMcp();
try {
	await test('initialize answers with the cloakbin server info', async () => {
		const res = await mcp.request('initialize', {
			protocolVersion: LATEST_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: { name: 'cloakbin-test', version: '0.0.0' }
		});
		assert.equal(res.error, undefined, JSON.stringify(res.error));
		assert.equal(res.result.serverInfo.name, 'cloakbin');
		assert.ok(res.result.capabilities.tools, 'tools capability missing');
		mcp.notify('notifications/initialized');
	});

	await test('tools/list has exactly the three paste tools, none that runs commands', async () => {
		const res = await mcp.request('tools/list', {});
		const names = res.result.tools.map((t) => t.name).sort();
		assert.deepEqual(names, ['create_paste', 'create_secret_link', 'read_paste']);
		const secretTool = res.result.tools.find((t) => t.name === 'create_secret_link');
		assert.match(secretTool.description, /Do not repeat the secret/);
		for (const tool of res.result.tools) assert.equal(tool.inputSchema.type, 'object');
	});

	let link;
	await test('create_paste then read_paste round-trips; the server stores only ciphertext', async () => {
		const created = await call(mcp, 'create_paste', { content: secret, language: 'text' });
		assert.notEqual(created.result.isError, true, textOf(created));
		link = textOf(created).split('\n')[0];
		assert.match(link, new RegExp(`^${fake.host}/p/id\\d+#[A-Za-z0-9_-]+$`));
		const stored = fake.pastes.get(link.split('/p/')[1].split('#')[0]);
		assert.equal(stored.burn, false);
		assert.equal(stored.language, 'text');
		assert.equal(Buffer.from(stored.content, 'base64').includes(secret), false);
		const read = await call(mcp, 'read_paste', { link });
		assert.notEqual(read.result.isError, true, textOf(read));
		assert.equal(textOf(read), secret);
	});

	await test('password paste round-trips and needs the password', async () => {
		const created = await call(mcp, 'create_paste', { content: secret, password: 'pw-test' });
		const pwLink = textOf(created).split('\n')[0];
		assert.equal(pwLink.includes('#'), false);
		const missing = await call(mcp, 'read_paste', { link: pwLink });
		assert.equal(missing.result.isError, true);
		assert.match(textOf(missing), /password-protected; pass password/);
		const read = await call(mcp, 'read_paste', { link: pwLink, password: 'pw-test' });
		assert.equal(textOf(read), secret);
	});

	await test('create_secret_link always burns, defaults to 1h, and reads once', async () => {
		const created = await call(mcp, 'create_secret_link', { content: secret });
		const once = textOf(created).split('\n')[0];
		const stored = fake.pastes.get(once.split('/p/')[1].split('#')[0]);
		assert.equal(stored.burn, true);
		assert.equal(stored.expiry, '1h');
		const refused = await call(mcp, 'read_paste', { link: once });
		assert.equal(refused.result.isError, true);
		assert.match(textOf(refused), /burn-after-read.*burn: true/);
		const read = await call(mcp, 'read_paste', { link: once, burn: true });
		assert.equal(textOf(read), secret);
		const again = await call(mcp, 'read_paste', { link: once, burn: true });
		assert.equal(again.result.isError, true);
	});

	await test('read_paste refuses binary content', async () => {
		const { encrypt } = await import('../src/crypto.js');
		const binLink = fake.add('bin', await encrypt(Buffer.from([0xff, 0xfe, 0x00, 0x80])));
		const res = await call(mcp, 'read_paste', { link: binLink });
		assert.equal(res.result.isError, true);
		assert.match(textOf(res), /binary/);
	});

	await test('bad arguments come back as tool errors', async () => {
		const res = await call(mcp, 'create_paste', { content: secret, expiry: 'forever' });
		assert.equal(res.result.isError, true);
		assert.match(textOf(res), /invalid expiry/);
	});

	await test('stdout carries only JSON-RPC and stderr never shows the secret', async () => {
		assert.deepEqual(mcp.stray, []);
		assert.equal(mcp.stderr.includes(secret), false);
	});

	await test('the server exits cleanly when stdin closes', async () => {
		assert.equal(await mcp.close(), 0);
	});
} finally {
	if (mcp.child.exitCode === null) mcp.child.kill();
	await fake.close();
	rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
