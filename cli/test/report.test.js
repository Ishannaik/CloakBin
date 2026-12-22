/**
 * cloakbin report: reasons, key stripping, and that the CLI never sends a report itself.
 * End-to-end tests run the real CLI against a local fake server. No network.
 * Run: node test/report.test.js
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { askReason, fetchReasons, matchReason, pasteTarget, reportUrl } from '../src/report.js';
import { saveToken } from '../src/auth.js';

const cliPath = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const KEY = 'SECRETkeyMaterial_do-not-send0123456789abcd';
const TOKEN = 'tok_' + 'c'.repeat(28);
const REASONS = ['dmca', 'abuse', 'spam', 'other', 'child_abuse'];

/** @param {number} status @param {string} body */
const answer = (status, body) => ({
	host: 'https://paste.example',
	ua: 'cloakbin-cli/test',
	fetch: async () => new Response(body, { status })
});

describe('reasons', () => {
	it('matches the server names in any case, with "-" or "_"', () => {
		assert.equal(matchReason('spam', REASONS), 'spam');
		assert.equal(matchReason(' DMCA ', REASONS), 'dmca');
		assert.equal(matchReason('child-abuse', REASONS), 'child_abuse');
		assert.equal(matchReason('rude', REASONS), null);
		assert.equal(matchReason('', REASONS), null);
	});

	it('takes the list from the server and drops anything unsafe in it', async () => {
		const body = JSON.stringify({ reasons: ['spam', 'x&calc', '../up', 7, 'child_abuse'] });
		assert.deepEqual(await fetchReasons(answer(200, body)), ['spam', 'child_abuse']);
	});

	it('says so when the server has no report form', async () => {
		for (const [status, body] of /** @type {[number, string][]} */ ([
			[404, '{}'],
			[405, ''],
			[200, '<!doctype html>'],
			[200, '{"reasons":[]}'],
			[200, 'null']
		])) {
			await assert.rejects(
				fetchReasons(answer(status, body)),
				/paste\.example has no report form/,
				`${status} ${body}`
			);
		}
	});

	it('does not call a broken server "unsupported"', async () => {
		await assert.rejects(fetchReasons(answer(500, '{}')), /HTTP 500/);
	});

	it('asks until it gets a number or a name, and gives up at the end of input', async () => {
		const ask = (text) => {
			const input = new PassThrough();
			input.end(text);
			return askReason(REASONS, { input, output: new PassThrough() });
		};
		assert.equal(await ask('3\n'), 'spam');
		assert.equal(await ask('9\nnope\nother\n'), 'other');
		assert.equal(await ask('0\n'), null);
		assert.equal(await ask(''), null);
	});
});

describe('the form address', () => {
	it('drops the key and keeps the link host', () => {
		const target = pasteTarget(`https://paste.example/p/Ab12Cd34#${KEY}`, 'https://other.example');
		assert.deepEqual(target, { host: 'https://paste.example', id: 'Ab12Cd34' });
		assert.equal(
			reportUrl(target.host, target.id, 'spam'),
			'https://paste.example/report/paste/Ab12Cd34?reason=spam'
		);
	});

	it('has no character that the browser opener refuses', () => {
		assert.doesNotMatch(
			reportUrl('https://paste.example', 'a.b_c~d-e', 'child_abuse'),
			/[\s"'`^&|<>%!$;(){}\\]/
		);
	});
});

describe('cloakbin report (end to end)', () => {
	/** @type {{ method?: string, url?: string, auth?: string, body: string }[]} */
	const seen = [];
	/** @type {import('node:http').Server} */
	let server;
	let host = '';
	let dir = '';
	let hasForm = true;

	/** @param {string[]} args */
	const cli = (args) =>
		new Promise((resolve) => {
			const child = execFile(
				process.execPath,
				[cliPath, ...args],
				{
					env: { ...process.env, CLOAKBIN_CONFIG_DIR: dir, CLOAKBIN_HOST: host, NO_COLOR: '1' },
					timeout: 20000
				},
				(err, stdout, stderr) =>
					resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
			);
			child.stdin?.end('');
		});

	before(async () => {
		dir = mkdtempSync(join(tmpdir(), 'cloakbin-report-'));
		server = createServer((req, res) => {
			let body = '';
			req.on('data', (c) => (body += c));
			req.on('end', () => {
				seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
				const ok = hasForm && req.method === 'GET' && req.url === '/api/report';
				res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
				res.end(JSON.stringify(ok ? { reasons: REASONS } : { error: 'Not found' }));
			});
		});
		await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
		const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
		host = `http://127.0.0.1:${port}`;
		saveToken(host, TOKEN, { CLOAKBIN_CONFIG_DIR: dir });
	});

	beforeEach(() => {
		seen.length = 0;
		hasForm = true;
	});

	after(() => {
		server.close();
		rmSync(dir, { recursive: true, force: true });
	});

	/** One GET for the reasons: no POST, no body, no login, no key, no paste id. */
	function assertOnlyReadReasons() {
		assert.deepEqual(seen, [{ method: 'GET', url: '/api/report', auth: undefined, body: '' }]);
	}

	it('prints the form address and never posts a report', async () => {
		const r = await cli(['report', `${host}/p/Ab12Cd34#${KEY}`, '--reason', 'spam']);
		assert.equal(r.code, 0, r.stderr);
		assert.equal(r.stdout, `${host}/report/paste/Ab12Cd34?reason=spam\n`);
		assert.match(r.stderr, /Not sent yet/);
		assert.ok(!(r.stdout + r.stderr).includes(KEY));
		assertOnlyReadReasons();
	});

	it('--json says that nothing was submitted', async () => {
		const r = await cli(['report', `Ab12Cd34#${KEY}`, '--reason=Child-Abuse', '--json']);
		assert.equal(r.code, 0, r.stderr);
		assert.deepEqual(JSON.parse(r.stdout), {
			url: `${host}/report/paste/Ab12Cd34?reason=child_abuse`,
			id: 'Ab12Cd34',
			host,
			reason: 'child_abuse',
			submitted: false
		});
		assert.equal(r.stderr, '');
		assertOnlyReadReasons();
	});

	it('refuses an unknown reason and lists the real ones', async () => {
		const r = await cli(['report', 'Ab12Cd34', '--reason', `rude#${KEY}`]);
		assert.equal(r.code, 1);
		assert.equal(r.stdout, '');
		assert.match(
			r.stderr,
			/unknown --reason "rude"; use one of: dmca, abuse, spam, other, child_abuse/
		);
		assert.ok(!r.stderr.includes(KEY));
	});

	it('needs --reason without a terminal', async () => {
		const r = await cli(['report', 'Ab12Cd34', '--json']);
		assert.equal(r.code, 1);
		assert.match(JSON.parse(r.stderr).error, /needs --reason .* use one of: dmca/);
	});

	it('gives a clear error on a server without the form', async () => {
		hasForm = false;
		const r = await cli(['report', 'Ab12Cd34', '--reason', 'spam']);
		assert.equal(r.code, 1);
		assert.equal(r.stdout, '');
		assert.match(r.stderr, /has no report form/);
	});

	it('never repeats the key when the link is wrong', async () => {
		for (const bad of [`https://#${KEY}`, `not an id#${KEY}`, `ftp://x.example/a#${KEY}`]) {
			const r = await cli(['report', bad, '--reason', 'spam']);
			assert.equal(r.code, 1);
			assert.ok(!(r.stdout + r.stderr).includes(KEY), bad);
		}
		assert.equal(seen.length, 0);
	});
});
