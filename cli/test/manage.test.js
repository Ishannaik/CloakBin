/**
 * cloakbin delete / list: argument parsing, key stripping, the confirm step and output.
 * Unit tests use a stubbed fetch; end-to-end tests run the real CLI against a local fake
 * server. No network.
 * Run: node test/manage.test.js
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { saveToken } from '../src/auth.js';
import {
	askYesNo,
	confirmMode,
	deleteRemote,
	deleteTarget,
	formatBytes,
	formatTable,
	formatTime,
	listPage,
	listPastes,
	MAX_PAGES,
	parseLimit
} from '../src/manage.js';

const cliPath = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const TOKEN = 'tok_' + 'b'.repeat(28);
const KEY = 'SECRETkeyMaterial_do-not-send0123456789abcd';
const UA = 'cloakbin-cli/test';

/** @typedef {{ method?: string, url?: string, headers: import('node:http').IncomingHttpHeaders, body: string }} Seen */

/**
 * A fetch stub that records calls and answers from `reply`.
 * @param {(url: string, init: RequestInit) => Response} reply
 */
function stubFetch(reply) {
	/** @type {{ url: string, init: RequestInit }[]} */
	const calls = [];
	/** @type {typeof globalThis.fetch} */
	const fetch = async (input, init = {}) => {
		const url = String(input);
		calls.push({ url, init });
		return reply(url, init);
	};
	return { fetch, calls };
}

/**
 * @param {number} status
 * @param {unknown} [body]
 */
const jsonResponse = (status, body) =>
	new Response(body === undefined ? null : JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});

const paste = (id, extra = {}) => ({
	id,
	customUrl: null,
	createdAt: '2026-12-20T08:05:59.000Z',
	expiresAt: '2026-12-27T08:05:59.000Z',
	size: 2048,
	language: 'plaintext',
	burnAfterRead: false,
	hasPassword: false,
	...extra
});

describe('deleteTarget', () => {
	const host = 'https://default.example';

	it('takes a full link, keeps its host and drops the key', () => {
		for (const ref of [
			`https://paste.example.com/p/Ab12Cd34#${KEY}`,
			`https://paste.example.com/r/Ab12Cd34#${KEY}`,
			`https://paste.example.com/Ab12Cd34#${KEY}`,
			'https://paste.example.com/p/Ab12Cd34'
		]) {
			const t = deleteTarget(ref, host);
			assert.deepEqual(t, { host: 'https://paste.example.com', id: 'Ab12Cd34' }, ref);
			assert.ok(!JSON.stringify(t).includes(KEY));
		}
	});

	it('takes a bare id or id#key on the default host', () => {
		assert.deepEqual(deleteTarget('Ab12Cd34', host), { host, id: 'Ab12Cd34' });
		assert.deepEqual(deleteTarget(`Ab12Cd34#${KEY}`, host), { host, id: 'Ab12Cd34' });
	});

	it('keeps a port and plain http for local servers', () => {
		assert.deepEqual(deleteTarget('http://127.0.0.1:5173/p/xyz#k', host), {
			host: 'http://127.0.0.1:5173',
			id: 'xyz'
		});
	});

	it('rejects junk without repeating the key in the error', () => {
		for (const ref of [
			`https://[broken/p/x#${KEY}`,
			`ftp://paste.example.com/p/x#${KEY}`,
			`#${KEY}`,
			`https://paste.example.com/#${KEY}`,
			`bad id with spaces#${KEY}`,
			`a/b#${KEY}`
		]) {
			assert.throws(
				() => deleteTarget(ref, host),
				(err) => err instanceof Error && !err.message.includes(KEY),
				ref
			);
		}
	});
});

describe('confirmMode', () => {
	it('skips the question with --yes, terminal or not', () => {
		assert.equal(confirmMode({ yes: true, isTTY: true }), 'skip');
		assert.equal(confirmMode({ yes: true, isTTY: false }), 'skip');
	});

	it('asks in a terminal', () => {
		assert.equal(confirmMode({ yes: false, isTTY: true }), 'ask');
	});

	it('refuses without a terminal and without --yes', () => {
		assert.throws(() => confirmMode({ yes: false, isTTY: false }), /--yes/);
	});
});

describe('askYesNo', () => {
	/** @param {string | null} typed null closes the input without an answer */
	async function ask(typed) {
		const input = new PassThrough();
		const output = new PassThrough();
		let shown = '';
		output.on('data', (c) => (shown += c));
		const answer = askYesNo('Delete? [y/N] ', { input, output });
		if (typed === null) input.end();
		else input.write(typed + '\n');
		return { answer: await answer, shown };
	}

	it('says yes only to y or yes', async () => {
		for (const typed of ['y', 'Y', 'yes', ' YES ']) assert.equal((await ask(typed)).answer, true);
		for (const typed of ['', 'n', 'no', 'yep', 'sure']) {
			assert.equal((await ask(typed)).answer, false, typed);
		}
	});

	it('shows the question and treats closed input as no', async () => {
		const { answer, shown } = await ask(null);
		assert.equal(answer, false);
		assert.match(shown, /Delete\? \[y\/N\]/);
	});
});

describe('parseLimit', () => {
	it('accepts 1 to 100', () => {
		assert.equal(parseLimit('1'), 1);
		assert.equal(parseLimit('100'), 100);
	});

	it('rejects everything else', () => {
		for (const v of ['0', '101', '-1', '2.5', 'ten', '']) assert.throws(() => parseLimit(v), v);
	});
});

describe('deleteRemote', () => {
	const remote = (fetch) => ({ host: 'https://paste.example.com', token: TOKEN, ua: UA, fetch });

	it('sends DELETE with the token, no redirects, and only the id', async () => {
		const { fetch, calls } = stubFetch(() => jsonResponse(200, { success: true }));
		await deleteRemote(remote(fetch), 'Ab12Cd34');
		assert.equal(calls.length, 1);
		const [{ url, init }] = calls;
		assert.equal(url, 'https://paste.example.com/api/paste/Ab12Cd34');
		assert.equal(init.method, 'DELETE');
		assert.equal(init.redirect, 'error');
		assert.deepEqual(init.headers, { Authorization: `Bearer ${TOKEN}`, 'User-Agent': UA });
		assert.equal(init.body, undefined);
	});

	it('explains 401, 403, 404 and 405', async () => {
		const cases = [
			[401, /not signed in: run cloakbin login/],
			[403, /only delete your own pastes/],
			[404, /not found/],
			[405, /does not support deleting/]
		];
		for (const [status, message] of cases) {
			const { fetch } = stubFetch(() => jsonResponse(status, { error: 'x' }));
			await assert.rejects(deleteRemote(remote(fetch), 'id1'), message, String(status));
		}
	});

	it("passes on the server's error text for other failures", async () => {
		const { fetch } = stubFetch(() => jsonResponse(500, { error: 'database down' }));
		await assert.rejects(deleteRemote(remote(fetch), 'id1'), /database down/);
	});
});

describe('listPage and listPastes', () => {
	const remote = (fetch) => ({ host: 'https://paste.example.com', token: TOKEN, ua: UA, fetch });

	it('asks for one page with the limit and the token', async () => {
		const { fetch, calls } = stubFetch(() =>
			jsonResponse(200, { pastes: [paste('a')], nextCursor: 'c1' })
		);
		const page = await listPage(remote(fetch), { limit: 20 });
		assert.deepEqual(page, { pastes: [paste('a')], nextCursor: 'c1' });
		assert.equal(calls[0].url, 'https://paste.example.com/api/cli/pastes?limit=20');
		assert.equal(calls[0].init.redirect, 'error');
		assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
	});

	it('--all follows nextCursor to the end', async () => {
		const pages = {
			'': { pastes: [paste('a'), paste('b')], nextCursor: 'c1' },
			c1: { pastes: [paste('c')], nextCursor: 'c2' },
			c2: { pastes: [paste('d')], nextCursor: null }
		};
		const { fetch, calls } = stubFetch((url) => {
			const cursor = new URL(url).searchParams.get('cursor') ?? '';
			return jsonResponse(200, pages[cursor]);
		});
		const all = await listPastes(remote(fetch), { limit: 2, all: true });
		assert.deepEqual(
			all.pastes.map((p) => p.id),
			['a', 'b', 'c', 'd']
		);
		assert.equal(all.nextCursor, null);
		assert.equal(calls.length, 3);
	});

	it('--all fails, not a silent partial list, when the server repeats a cursor', async () => {
		const { fetch, calls } = stubFetch(() =>
			jsonResponse(200, { pastes: [paste('a')], nextCursor: 'same' })
		);
		await assert.rejects(listPastes(remote(fetch), { all: true }), /repeated a page.*not complete/);
		assert.equal(calls.length, 2);
	});

	it('--all fails when the page cap stops it with pages left', async () => {
		let n = 0;
		const { fetch, calls } = stubFetch(() =>
			jsonResponse(200, { pastes: [paste(`p${n}`)], nextCursor: `c${++n}` })
		);
		await assert.rejects(
			listPastes(remote(fetch), { limit: 1, all: true }),
			new RegExp(`stopped after ${MAX_PAGES} pages.*--limit`)
		);
		assert.equal(calls.length, MAX_PAGES);
	});

	it('--all succeeds when the last page arrives exactly at the cap', async () => {
		let n = 0;
		const { fetch, calls } = stubFetch(() => {
			n++;
			return jsonResponse(200, {
				pastes: [paste(`p${n}`)],
				nextCursor: n < MAX_PAGES ? `c${n}` : null
			});
		});
		const all = await listPastes(remote(fetch), { limit: 1, all: true });
		assert.equal(all.pastes.length, MAX_PAGES);
		assert.equal(all.nextCursor, null);
		assert.equal(calls.length, MAX_PAGES);
	});

	it('without --all, returns the first page and its cursor', async () => {
		const { fetch, calls } = stubFetch(() =>
			jsonResponse(200, { pastes: [paste('a')], nextCursor: 'c1' })
		);
		const one = await listPastes(remote(fetch), {});
		assert.equal(one.nextCursor, 'c1');
		assert.equal(calls.length, 1);
	});

	it('explains 401 and a server without the endpoint', async () => {
		for (const [status, message] of [
			[401, /not signed in: run cloakbin login/],
			[404, /does not support listing/],
			[405, /does not support listing/]
		]) {
			const { fetch } = stubFetch(() => jsonResponse(status, {}));
			await assert.rejects(listPage(remote(fetch)), message);
		}
	});

	it('rejects a malformed response', async () => {
		const { fetch } = stubFetch(() => jsonResponse(200, { pastes: 'nope' }));
		await assert.rejects(listPage(remote(fetch)), /invalid list response/);
	});
});

describe('output formatting', () => {
	it('formats times, sizes and expiry', () => {
		assert.equal(formatTime('2026-12-20T08:05:59.000Z'), '2026-12-20 08:05');
		assert.equal(formatTime(null), 'never');
		assert.equal(formatTime('garbage'), '?');
		assert.equal(formatBytes(512), '512 B');
		assert.equal(formatBytes(2048), '2.0 KB');
		assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
	});

	it('prints an aligned table with flags', () => {
		const table = formatTable([
			paste('Ab12Cd34', { burnAfterRead: true, hasPassword: true }),
			paste('Zz99', { size: 100, expiresAt: null, customUrl: 'notes' })
		]);
		assert.equal(
			table,
			[
				'ID            CREATED (UTC)     EXPIRES (UTC)       SIZE  FLAGS',
				'Ab12Cd34      2026-12-20 08:05  2026-12-27 08:05  2.0 KB  burn,password',
				'Zz99 (notes)  2026-12-20 08:05  never              100 B  -',
				''
			].join('\n')
		);
	});

	it('neutralises control characters a server could send', () => {
		const table = formatTable([paste('a\u001b[2Jb')]);
		assert.ok(!table.includes('\u001b'));
	});
});

// ---------------------------------------------------------------------------
// The real CLI against a fake server
// ---------------------------------------------------------------------------

/** @returns {Promise<{ host: string, seen: Seen[], close: () => Promise<void> }>} */
function fakeServer() {
	/** @type {Seen[]} */
	const seen = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			seen.push({ method: req.method, url: req.url, headers: req.headers, body });
			const send = (status, data) => {
				res.writeHead(status, { 'content-type': 'application/json' });
				res.end(JSON.stringify(data));
			};
			if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'no' });
			const url = new URL(req.url ?? '/', 'http://x');
			if (req.method === 'DELETE' && url.pathname === '/api/paste/Mine1234') {
				return send(200, { success: true });
			}
			if (req.method === 'DELETE' && url.pathname === '/api/paste/Theirs99') {
				return send(403, { error: 'You can only delete your own pastes' });
			}
			if (req.method === 'DELETE') return send(404, { error: 'Paste not found' });
			if (req.method === 'GET' && url.pathname === '/api/cli/pastes') {
				const cursor = url.searchParams.get('cursor');
				if (!cursor) {
					return send(200, {
						pastes: [paste('Mine1234', { burnAfterRead: true })],
						nextCursor: 'page2'
					});
				}
				return send(200, { pastes: [paste('Older567')], nextCursor: null });
			}
			send(404, { error: 'Not found' });
		});
	});
	return new Promise((resolve) => {
		server.listen(0, '127.0.0.1', () => {
			const address = /** @type {import('node:net').AddressInfo} */ (server.address());
			resolve({
				host: `http://127.0.0.1:${address.port}`,
				seen,
				close: () => new Promise((done) => server.close(() => done()))
			});
		});
	});
}

/**
 * Run the CLI without a terminal (execFile gives it pipes).
 * @param {string[]} args
 * @param {Record<string, string>} env
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function cli(args, env) {
	return new Promise((resolve) => {
		const child = execFile(
			process.execPath,
			[cliPath, ...args],
			{ env: { ...process.env, ...env, NO_COLOR: '1' }, timeout: 20000 },
			(err, stdout, stderr) =>
				resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
		);
		child.stdin?.end('');
	});
}

describe('cloakbin delete and list (end to end)', () => {
	/** @type {Awaited<ReturnType<typeof fakeServer>>} */
	let server;
	let dir = '';
	/** @type {Record<string, string>} */
	let signedIn = {};
	/** @type {Record<string, string>} */
	let signedOut = {};

	before(async () => {
		server = await fakeServer();
		dir = mkdtempSync(join(tmpdir(), 'cloakbin-manage-'));
		signedIn = { CLOAKBIN_CONFIG_DIR: join(dir, 'in'), CLOAKBIN_HOST: server.host };
		signedOut = { CLOAKBIN_CONFIG_DIR: join(dir, 'out'), CLOAKBIN_HOST: server.host };
		saveToken(server.host, TOKEN, { CLOAKBIN_CONFIG_DIR: signedIn.CLOAKBIN_CONFIG_DIR });
	});

	after(async () => {
		await server.close();
		rmSync(dir, { recursive: true, force: true });
	});

	it('deletes by full link; the key never leaves the machine', async () => {
		server.seen.length = 0;
		const link = `${server.host}/p/Mine1234#${KEY}`;
		const r = await cli(['delete', link, '--yes'], signedIn);
		assert.equal(r.code, 0, r.stderr);
		assert.match(r.stderr, /Deleted Mine1234/);
		assert.equal(server.seen.length, 1);
		const [req] = server.seen;
		assert.equal(req.method, 'DELETE');
		assert.equal(req.url, '/api/paste/Mine1234');
		assert.equal(req.body, '');
		const everything = JSON.stringify(server.seen) + r.stdout + r.stderr;
		assert.ok(!everything.includes(KEY), 'key leaked into the request or output');
	});

	it('keeps the key out of the request and output when the delete fails', async () => {
		server.seen.length = 0;
		for (const [id, message] of [
			['Theirs99', /only delete your own pastes/],
			['Gone0000', /not found/]
		]) {
			const r = await cli(['delete', `${server.host}/p/${id}#${KEY}`, '-y'], signedIn);
			assert.equal(r.code, 1);
			assert.match(r.stderr, message);
			assert.ok(!(r.stdout + r.stderr).includes(KEY));
		}
		assert.ok(!JSON.stringify(server.seen).includes(KEY));
	});

	it('keeps the key out of unknown-flag errors for ids that start with -', async () => {
		server.seen.length = 0;
		for (const args of [
			['delete', `-Ab12Cd34#${KEY}`, '--yes'],
			['delete', `--Ab12Cd34#${KEY}`, '--yes'],
			['get', `-Ab12Cd34#${KEY}`],
			['delete', `-Ab12Cd34#${KEY}`, '--yes', '--json']
		]) {
			const r = await cli(args, signedIn);
			assert.equal(r.code, 1, args.join(' '));
			assert.match(r.stderr, /unknown flag -{1,2}Ab12Cd34/);
			assert.ok(!(r.stdout + r.stderr).includes(KEY), `key leaked: ${args.join(' ')}`);
		}
		assert.equal(server.seen.length, 0);
		const sep = await cli(['delete', '--yes', '--', `-Ab12Cd34#${KEY}`], signedIn);
		assert.doesNotMatch(sep.stderr, /unknown flag/);
		assert.ok(!(sep.stdout + sep.stderr).includes(KEY));
		assert.ok(!JSON.stringify(server.seen).includes(KEY));
	});

	it('without a terminal, refuses to delete unless --yes, and sends nothing', async () => {
		server.seen.length = 0;
		const r = await cli(['delete', `Mine1234#${KEY}`], signedIn);
		assert.equal(r.code, 1);
		assert.match(r.stderr, /--yes/);
		assert.ok(!r.stderr.includes(KEY));
		assert.equal(server.seen.length, 0);
	});

	it('needs a login for delete and list, and sends nothing without one', async () => {
		server.seen.length = 0;
		for (const args of [['delete', 'Mine1234', '--yes'], ['list']]) {
			const r = await cli(args, signedOut);
			assert.equal(r.code, 1);
			assert.match(r.stderr, /not signed in to .*: run cloakbin login --host /);
		}
		const anon = await cli(['list', '--anon'], signedIn);
		assert.equal(anon.code, 1);
		assert.match(anon.stderr, /needs your login/);
		assert.equal(server.seen.length, 0);
	});

	it('reports an ended login', async () => {
		const other = await fakeServer();
		try {
			const env = { CLOAKBIN_CONFIG_DIR: join(dir, 'ended'), CLOAKBIN_HOST: other.host };
			saveToken(other.host, 'tok_ended_' + 'c'.repeat(20), {
				CLOAKBIN_CONFIG_DIR: env.CLOAKBIN_CONFIG_DIR
			});
			const r = await cli(['list'], env);
			assert.equal(r.code, 1);
			assert.match(r.stderr, /not signed in: run cloakbin login/);
		} finally {
			await other.close();
		}
	});

	it('--json prints a delete receipt', async () => {
		const r = await cli(['delete', 'Mine1234', '--yes', '--json'], signedIn);
		assert.equal(r.code, 0, r.stderr);
		assert.deepEqual(JSON.parse(r.stdout), { deleted: 'Mine1234', host: server.host });
	});

	it('list prints a table and points at --all when there is more', async () => {
		server.seen.length = 0;
		const r = await cli(['list', '--limit', '1'], signedIn);
		assert.equal(r.code, 0, r.stderr);
		assert.match(r.stdout, /^ID\s+CREATED \(UTC\)\s+EXPIRES \(UTC\)\s+SIZE\s+FLAGS\n/);
		assert.match(r.stdout, /Mine1234 .* burn\n$/);
		assert.match(r.stderr, /--all/);
		assert.equal(server.seen[0].url, '/api/cli/pastes?limit=1');
	});

	it('list --all --json gives every page as JSON', async () => {
		const r = await cli(['list', '--all', '--json'], signedIn);
		assert.equal(r.code, 0, r.stderr);
		const out = JSON.parse(r.stdout);
		assert.deepEqual(
			out.pastes.map((p) => p.id),
			['Mine1234', 'Older567']
		);
		assert.equal(out.nextCursor, null);
	});

	it('rejects bad arguments', async () => {
		for (const [args, message] of [
			[['list', '--limit', '0'], /--limit must be/],
			[['list', 'extra'], /usage: cloakbin list/],
			[['delete'], /usage: cloakbin delete/],
			[['delete', 'a', 'b', '--yes'], /usage: cloakbin delete/]
		]) {
			const r = await cli(args, signedIn);
			assert.equal(r.code, 1, args.join(' '));
			assert.match(r.stderr, message);
		}
	});
});
