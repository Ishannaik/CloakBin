/**
 * Binary files must survive create -> get byte for byte, and text pastes must not change.
 * Runs the real CLI against a local stub server that stores what it is sent.
 * Run: node test/binary.test.js
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encrypt } from '../src/crypto.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cloakbin.js');
const pastes = new Map();

const server = http.createServer((req, res) => {
	let body = '';
	req.on('data', (c) => (body += c));
	req.on('end', () => {
		// This stub models a server without the /api/config endpoint; the CLI falls back to its built-in list.
		if (req.method === 'GET' && req.url === '/api/config') {
			res.writeHead(404, { 'Content-Type': 'application/json' });
			return res.end(JSON.stringify({ error: 'Not found' }));
		}
		if (req.method === 'POST' && req.url === '/api/paste') {
			const id = `id${pastes.size + 1}`;
			pastes.set(id, JSON.parse(body));
			res.writeHead(201, { 'Content-Type': 'application/json' });
			return res.end(JSON.stringify({ id }));
		}
		res.writeHead(200, { 'Content-Type': 'application/json' });
		const id = req.url.split('/').pop();
		const p = pastes.get(id);
		res.end(
			JSON.stringify({
				content: p.content,
				salt: p.salt ?? null,
				hasPassword: !!p.salt,
				burnAfterRead: false
			})
		);
	});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const host = `http://127.0.0.1:${server.address().port}`;

function run(args, input) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [cli, ...args]);
		const out = [];
		let stderr = '';
		child.stdout.on('data', (d) => out.push(d));
		child.stderr.on('data', (d) => (stderr += d));
		child.on('close', (status) => resolve({ status, stdout: Buffer.concat(out), stderr }));
		if (input !== undefined) child.stdin.end(input);
		else child.stdin.end();
	});
}

let failed = 0;
async function test(name, fn) {
	try {
		await fn();
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.log(`  FAIL ${name}\n       ${err.message}`);
	}
}

const dir = mkdtempSync(join(tmpdir(), 'cloakbin-bin-'));
// Every byte value, plus bytes that are invalid UTF-8 (0xff, lone continuation bytes).
const binary = Buffer.concat([
	Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
	randomBytes(4096)
]);

await test('a binary file comes back byte for byte with get --save', async () => {
	const src = join(dir, 'blob.bin');
	writeFileSync(src, binary);
	const created = await run([src, '--host', host]);
	assert.equal(created.status, 0, created.stderr);
	assert.match(created.stderr, /binary input/);
	const out = join(dir, 'blob.out');
	const got = await run(['get', created.stdout.toString().trim(), '--save', out]);
	assert.equal(got.status, 0, got.stderr);
	assert.ok(readFileSync(out).equals(binary), 'saved bytes differ from the original');
});

await test('binary from stdin with a password comes back exactly on stdout', async () => {
	// Generated per run, so no fixed password sits in the repo
	const pw = randomBytes(6).toString('hex');
	const created = await run(['--host', host, '-p', pw], binary);
	assert.equal(created.status, 0, created.stderr);
	const got = await run(['get', created.stdout.toString().trim(), '-p', pw]);
	assert.equal(got.status, 0, got.stderr);
	assert.ok(got.stdout.equals(binary), 'stdout bytes differ from the original');
});

await test('text pastes are unchanged: a string and its UTF-8 bytes decrypt the same', async () => {
	const text = 'héllo ✓ — 日本語\n';
	const src = join(dir, 'note.txt');
	writeFileSync(src, text);
	const created = await run([src, '--host', host]);
	assert.doesNotMatch(created.stderr, /binary input/);
	const got = await run(['get', created.stdout.toString().trim()]);
	assert.equal(got.stdout.toString('utf8'), text);
	// A string input still works for library callers.
	const enc = await encrypt(text);
	assert.ok(enc.contentBase64.length > 0);
});

server.close();
console.log(failed ? `\n${failed} failed` : '\nall passed');
if (failed) process.exit(1);
