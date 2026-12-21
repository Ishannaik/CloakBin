/**
 * Manage your own pastes (`cloakbin delete`, `cloakbin list`). Both need `cloakbin login`.
 *
 * SECURITY: a link's `#key` is dropped here, before anything is printed or sent. The
 * server only ever gets the paste id, and error messages never repeat the link.
 */
import { createInterface } from 'node:readline';
import { pasteIdFromPath } from './paste-ref.js';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;
// Stop --all after this many pages, whatever the server says.
export const MAX_PAGES = 1000;
// Paste ids and custom paste names. Anything else is not a paste reference.
const PASTE_ID = /^[A-Za-z0-9._~-]{1,128}$/;

/** @typedef {typeof globalThis.fetch} Fetch */
/**
 * @typedef {object} ListedPaste
 * @property {string} id
 * @property {string | null} [customUrl]
 * @property {string} createdAt
 * @property {string | null} expiresAt
 * @property {number} size
 * @property {string} [language]
 * @property {boolean} burnAfterRead
 * @property {boolean} hasPassword
 */
/** @typedef {{ pastes: ListedPaste[], nextCursor: string | null }} ListPage */
/** @typedef {{ host: string, token: string, ua: string, fetch?: Fetch }} Remote */

/**
 * The server and paste id a reference points at. The key, if any, is discarded.
 * Accepts a full link (https://host/p/<id>#key, https://host/<id>#key), id#key or a bare id.
 * @param {string} ref
 * @param {string} defaultHost used for a bare id
 * @returns {{ host: string, id: string }}
 */
export function deleteTarget(ref, defaultHost) {
	// Cut the fragment first, so the key cannot reach a URL parser error or any message.
	const hash = ref.indexOf('#');
	const bare = hash === -1 ? ref : ref.slice(0, hash);
	let host = defaultHost;
	let id;
	if (bare.includes('://') || bare.startsWith('//')) {
		/** @type {URL} */
		let url;
		try {
			url = new URL(bare);
		} catch {
			throw new Error('not a valid paste link');
		}
		if (url.protocol !== 'https:' && url.protocol !== 'http:') {
			throw new Error('paste links must use http:// or https://');
		}
		host = url.origin;
		id = pasteIdFromPath(url.pathname);
	} else {
		id = bare;
	}
	if (!id) throw new Error('missing paste id');
	if (!PASTE_ID.test(id)) throw new Error('not a valid paste id or link');
	return { host, id };
}

/**
 * Whether to ask before deleting.
 * @param {{ yes: boolean, isTTY: boolean }} opts
 * @returns {'ask' | 'skip'}
 * @throws {Error} without a terminal and without --yes: there is nobody to ask
 */
export function confirmMode({ yes, isTTY }) {
	if (yes) return 'skip';
	if (isTTY) return 'ask';
	throw new Error('delete needs --yes when it is not run in a terminal');
}

/**
 * Ask a yes/no question. Only "y" or "yes" (any case) counts as yes.
 * @param {string} question
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} [io]
 * @returns {Promise<boolean>}
 */
export function askYesNo(question, { input = process.stdin, output = process.stderr } = {}) {
	return new Promise((resolve) => {
		const rl = createInterface({ input, output, terminal: false });
		let answered = false;
		rl.question(question, (answer) => {
			answered = true;
			rl.close();
			resolve(/^\s*y(es)?\s*$/i.test(answer));
		});
		// Ctrl+D or a closed input is a no.
		rl.on('close', () => {
			if (!answered) resolve(false);
		});
	});
}

/**
 * @param {Remote} remote
 * @param {string} path
 * @param {string} method
 * @returns {Promise<Response>}
 */
async function call({ host, token, ua, fetch = globalThis.fetch }, path, method) {
	try {
		return await fetch(`${host}${path}`, {
			method,
			headers: { Authorization: `Bearer ${token}`, 'User-Agent': ua },
			// SECURITY: never follow a redirect with the login attached
			redirect: 'error',
			signal: AbortSignal.timeout(30_000)
		});
	} catch (err) {
		throw new Error(`network error: ${err instanceof Error ? err.message : String(err)}`, {
			cause: err
		});
	}
}

/**
 * The server's `error` text when it sent one, else `HTTP <status>`.
 * @param {Response} res
 * @returns {Promise<string>}
 */
async function errorText(res) {
	try {
		/** @type {unknown} */
		const body = await res.json();
		const error = body && typeof body === 'object' ? /** @type {any} */ (body).error : null;
		if (typeof error === 'string' && error.length > 0 && error.length < 300) return error;
	} catch {
		/* not JSON */
	}
	return `HTTP ${res.status}`;
}

export const NOT_SIGNED_IN = 'not signed in: run cloakbin login';

/**
 * Delete one of your pastes.
 * @param {Remote} remote
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteRemote(remote, id) {
	const res = await call(remote, `/api/paste/${encodeURIComponent(id)}`, 'DELETE');
	if (res.ok) {
		await res.body?.cancel();
		return;
	}
	switch (res.status) {
		case 401:
			await res.body?.cancel();
			throw new Error(NOT_SIGNED_IN);
		case 403:
			await res.body?.cancel();
			throw new Error(
				'you can only delete your own pastes (this one is not yours, or was made without your login)'
			);
		case 404:
			await res.body?.cancel();
			throw new Error('paste not found; it may already be deleted or expired');
		case 405:
			await res.body?.cancel();
			throw new Error(`${remote.host} does not support deleting pastes`);
		default:
			throw new Error(await errorText(res));
	}
}

/**
 * @param {unknown} data
 * @returns {data is ListPage}
 */
function isListPage(data) {
	if (!data || typeof data !== 'object') return false;
	const { pastes, nextCursor } = /** @type {{ pastes?: unknown, nextCursor?: unknown }} */ (data);
	if (!Array.isArray(pastes)) return false;
	if (nextCursor !== null && nextCursor !== undefined && typeof nextCursor !== 'string') {
		return false;
	}
	return pastes.every(
		(p) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.createdAt === 'string'
	);
}

/**
 * One page of your pastes.
 * @param {Remote} remote
 * @param {{ limit?: number, cursor?: string | null }} [opts]
 * @returns {Promise<ListPage>}
 */
export async function listPage(remote, { limit = DEFAULT_LIMIT, cursor = null } = {}) {
	const query = new URLSearchParams({ limit: String(limit) });
	if (cursor) query.set('cursor', cursor);
	const res = await call(remote, `/api/cli/pastes?${query}`, 'GET');
	if (res.status === 401) {
		await res.body?.cancel();
		throw new Error(NOT_SIGNED_IN);
	}
	if (res.status === 404 || res.status === 405) {
		await res.body?.cancel();
		throw new Error(`${remote.host} does not support listing pastes`);
	}
	if (!res.ok) throw new Error(await errorText(res));
	/** @type {unknown} */
	let data;
	try {
		data = await res.json();
	} catch {
		throw new Error('invalid JSON in list response');
	}
	if (!isListPage(data)) throw new Error('server sent an invalid list response');
	return { pastes: data.pastes, nextCursor: data.nextCursor ?? null };
}

/**
 * Your pastes: one page, or with `all` every page. The result's nextCursor is null after --all.
 * @throws {Error} with `all`, when the pages cannot all be fetched (page cap or a repeated cursor)
 * @param {Remote} remote
 * @param {{ limit?: number, all?: boolean }} [opts]
 * @returns {Promise<ListPage>}
 */
export async function listPastes(remote, { limit = DEFAULT_LIMIT, all = false } = {}) {
	const first = await listPage(remote, { limit });
	if (!all) return first;
	const pastes = [...first.pastes];
	const seen = new Set();
	let cursor = first.nextCursor;
	for (let page = 1; cursor; page++) {
		// WHY throw: --all promises the whole list, so a partial one must not look complete.
		if (page >= MAX_PAGES) {
			throw new Error(
				`stopped after ${MAX_PAGES} pages and the list is not complete; use a larger --limit`
			);
		}
		// WHY: a server that hands back the same cursor would otherwise loop forever.
		if (seen.has(cursor)) throw new Error('the server repeated a page; the list is not complete');
		seen.add(cursor);
		const next = await listPage(remote, { limit, cursor });
		pastes.push(...next.pastes);
		cursor = next.nextCursor;
	}
	return { pastes, nextCursor: null };
}

/**
 * Parse --limit: a whole number from 1 to 100.
 * @param {string} value
 * @returns {number}
 */
export function parseLimit(value) {
	if (!/^\d+$/.test(value)) throw new Error(`--limit must be a number from 1 to ${MAX_LIMIT}`);
	const n = Number(value);
	if (n < 1 || n > MAX_LIMIT) throw new Error(`--limit must be a number from 1 to ${MAX_LIMIT}`);
	return n;
}

/**
 * "2026-12-21T10:30:15.000Z" → "2026-12-21 10:30" (UTC). Null means the paste never expires.
 * @param {string | null | undefined} iso
 * @returns {string}
 */
export function formatTime(iso) {
	if (iso === null || iso === undefined) return 'never';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '?';
	return d.toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * 512 → "512 B", 2048 → "2.0 KB", 3145728 → "3.0 MB"
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return '?';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * SECURITY: ids come from the server; control characters could rewrite the terminal.
 * @param {unknown} value
 * @returns {string}
 */
function printable(value) {
	// eslint-disable-next-line no-control-regex
	return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
}

/**
 * @param {ListedPaste} p
 * @returns {string}
 */
function flagsOf(p) {
	const flags = [];
	if (p.burnAfterRead) flags.push('burn');
	if (p.hasPassword) flags.push('password');
	return flags.length > 0 ? flags.join(',') : '-';
}

/**
 * A compact table, one paste per line. Times are UTC.
 * @param {ListedPaste[]} pastes
 * @returns {string}
 */
export function formatTable(pastes) {
	const rows = [
		['ID', 'CREATED (UTC)', 'EXPIRES (UTC)', 'SIZE', 'FLAGS'],
		...pastes.map((p) => [
			p.customUrl ? `${printable(p.id)} (${printable(p.customUrl)})` : printable(p.id),
			formatTime(p.createdAt),
			formatTime(p.expiresAt),
			formatBytes(p.size),
			flagsOf(p)
		])
	];
	const widths = rows[0].map((_, col) => Math.max(...rows.map((r) => r[col].length)));
	return (
		rows
			.map((r) =>
				r
					.map((cell, col) => (col === 3 ? cell.padStart(widths[col]) : cell.padEnd(widths[col])))
					.join('  ')
					.trimEnd()
			)
			.join('\n') + '\n'
	);
}
