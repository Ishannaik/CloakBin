/**
 * Prepare an abuse report (`cloakbin report`). The CLI never sends one: it builds the address of
 * the server's report form, and a person checks and submits that form in a browser.
 *
 * SECURITY: a link's `#key` is dropped by pasteTarget before anything is printed or requested.
 */
import { createInterface } from 'node:readline';
import { deleteTarget as pasteTarget } from './manage.js';

export { pasteTarget };

/** @typedef {typeof globalThis.fetch} Fetch */

const LABELS = {
	dmca: 'Copyright (DMCA)',
	abuse: 'Abuse or harassment',
	spam: 'Spam',
	other: 'Something else',
	child_abuse: 'Child sexual abuse material'
};
// A reason goes into a URL that is printed and handed to the system browser opener.
const REASON = /^[a-z][a-z_]{0,31}$/;

/**
 * The report reasons this server takes.
 * @param {{ host: string, ua: string, fetch?: Fetch }} remote
 * @returns {Promise<string[]>}
 * @throws {Error} when the server has no report form or cannot be reached
 */
export async function fetchReasons({ host, ua, fetch = globalThis.fetch }) {
	const unsupported = `${host} has no report form for the CLI; contact the people who run that server`;
	/** @type {Response} */
	let res;
	try {
		res = await fetch(`${host}/api/report`, {
			headers: { 'User-Agent': ua },
			redirect: 'error',
			signal: AbortSignal.timeout(10_000)
		});
	} catch (err) {
		throw new Error(`network error: ${err instanceof Error ? err.message : String(err)}`, {
			cause: err
		});
	}
	if (res.status === 404 || res.status === 405) {
		await res.body?.cancel();
		throw new Error(unsupported);
	}
	if (!res.ok) {
		await res.body?.cancel();
		throw new Error(`could not read the report reasons from ${host} (HTTP ${res.status})`);
	}
	/** @type {any} */
	let body;
	try {
		body = await res.json();
	} catch {
		// WHY: a server without this route can answer any address with its web page.
		throw new Error(unsupported);
	}
	const reasons = Array.isArray(body?.reasons)
		? body.reasons.filter((r) => typeof r === 'string' && REASON.test(r))
		: [];
	if (reasons.length === 0) throw new Error(unsupported);
	return reasons;
}

/**
 * The server's name for what was typed, or null. Accepts any case and "-" for "_".
 * @param {string} value
 * @param {string[]} reasons
 * @returns {string | null}
 */
export function matchReason(value, reasons) {
	const name = value.trim().toLowerCase().replaceAll('-', '_');
	return reasons.includes(name) ? name : null;
}

/**
 * Ask for the reason in a terminal: a number from the list, or a name.
 * @param {string[]} reasons
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} [io]
 * @returns {Promise<string | null>} null when the input ended without an answer
 */
export function askReason(reasons, { input = process.stdin, output = process.stderr } = {}) {
	const list = reasons.map((r, i) => `  ${i + 1}. ${LABELS[r] ?? r} (${r})`).join('\n');
	output.write(`Why are you reporting this paste?\n${list}\n`);
	return new Promise((resolve) => {
		const rl = createInterface({ input, output, terminal: false });
		const prompt = `Reason [1-${reasons.length}]: `;
		rl.on('line', (line) => {
			const answer = line.trim();
			const picked = /^\d+$/.test(answer)
				? (reasons[Number(answer) - 1] ?? null)
				: matchReason(answer, reasons);
			if (picked) {
				resolve(picked);
				rl.close();
			} else {
				output.write(prompt);
			}
		});
		rl.on('close', () => resolve(null));
		output.write(prompt);
	});
}

/**
 * The address of the report form, with the paste and the reason filled in.
 * WHY one query parameter: openBrowser refuses an address with "&" in it.
 * @param {string} host
 * @param {string} id
 * @param {string} reason
 */
export function reportUrl(host, id, reason) {
	return `${host.replace(/\/+$/, '')}/report/paste/${encodeURIComponent(id)}?reason=${reason}`;
}
