#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto';
import {
	closeSync,
	existsSync,
	ftruncateSync,
	linkSync,
	lstatSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
	writeSync
} from 'node:fs';
import {
	encrypt,
	decrypt,
	deriveAccessProof,
	keyFromBase64url,
	passwordKeyBytes
} from '../src/crypto.js';
import { detectLanguage } from '../src/lang-detect.js';
import { resolveExpiry } from '../src/duration.js';
import { loadConfig } from '../src/config.js';
import { discoverExpiryBuckets } from '../src/server-config.js';
import { canCopyAfterLinkError } from '../src/save.js';
import { shareUrl, validateHost as _validateHost } from '../src/host.js';
import { parsePasteRef as parsePasteRefRaw } from '../src/paste-ref.js';
import { clientHeader } from '../src/client-label.js';
import { fetchWithRules } from '../src/redirects.js';
import { statusLine } from '../src/status.js';
import {
	DEFAULT_LIMIT,
	askYesNo,
	confirmMode,
	deleteRemote,
	deleteTarget,
	formatTable,
	listPastes,
	parseLimit
} from '../src/manage.js';
import { askReason, fetchReasons, matchReason, pasteTarget, reportUrl } from '../src/report.js';
import {
	authHeader,
	deviceLogin,
	formatSize,
	loadToken,
	openBrowser,
	removeToken,
	saveToken,
	serverLogout,
	whoami
} from '../src/auth.js';

// WHY not node:buffer isUtf8: it needs Node 18.14, and the CLI supports all of Node 18
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
function isUtf8(bytes) {
	try {
		utf8Decoder.decode(bytes);
		return true;
	} catch {
		return false;
	}
}

const VERSION = '0.4.0';
const DEFAULT_HOST = 'https://cloakbin.com';
const LANG_RE = /^[a-zA-Z0-9_-]{1,30}$/;
const UA = `cloakbin-cli/${VERSION}`;
const argv = process.argv.slice(2);
let jsonOutput = false;
for (let i = 0; i < argv.length && argv[i] !== '--'; i++) {
	const arg = argv[i];
	if (arg === '--json' || arg.startsWith('--json=')) jsonOutput = true;
	else if (
		[
			'-p',
			'-e',
			'--password',
			'--expiry',
			'--lang',
			'--host',
			'--save',
			'--limit',
			'--reason'
		].includes(arg)
	)
		i++;
}

function usage() {
	return `cloakbin — zero-knowledge encrypted pastebin CLI

Usage:
  cloakbin [file] [flags]          Encrypt and upload (file, -, or stdin)
  cloakbin get <url-or-id> [flags] Fetch and decrypt a paste
  cat file | cloakbin [flags]      Encrypt from pipe
  cloakbin login                   Sign in, so your pastes use your account's limits
  cloakbin whoami                  Show the signed-in account and its paste size limit
  cloakbin logout                  Sign out on this machine and on the server
  cloakbin list                    List your pastes on the server (needs login)
  cloakbin delete <url-or-id>      Delete one of your pastes (needs login). The #key in a
                                   link stays on this machine
  cloakbin report <url-or-id>      Open the server's report form with the paste filled in. You
                                   send it there; the CLI never does. The #key stays here
  cloakbin run --env NAME=<link> [--env ...] [flags] -- <command> [args...]
                                   Run a command with pastes as env vars (see README)
  cloakbin mcp [--host <url>] [--dir <folder>] [--anon]
                                   MCP server over stdio (Node 20+)

Flags:
  -e, --expiry <bucket|duration>   Server expiry bucket or duration, e.g. 30m (config or 7d)
      --burn                       Create: burn after the first read. Get: confirm reading
                                   a burn-after-read paste, which deletes it
      --no-burn                    Override the config's create burn default
  -p, --password <pw>              Password-protect (no key in URL)
      --lang <language>            Syntax language hint (auto-detected from file ext)
      --host <url>                 Server: flag > CLOAKBIN_HOST > config > https://cloakbin.com
      --save <file>                Save privately (0600); never print decrypted contents
      --json                       JSON create/save/delete/report receipts and list output, for
                                   scripts; JSON errors on stderr
      --force                      Overwrite an existing file when used with --save
      --anon                       Do not use your login for this command
  -y, --yes                        Delete: do not ask first (required without a terminal)
      --limit <n>                  List: pastes per page, 1-100 (default 50)
      --all                        List: follow every page, not only the first
      --reason <reason>            Report: dmca, abuse, spam, other or child_abuse (asked for
                                   in a terminal when missing)
      --no-browser                 Interactive login and report: do not open a browser
  -h, --help                       Show help
  -v, --version                    Show version

Defaults: <configDir>/config.json: {"host":"https://your-server","burn":true,"expiry":"1h"}
Config dir: CLOAKBIN_CONFIG_DIR, or XDG_CONFIG_HOME/cloakbin, or ~/.config/cloakbin.
Windows default: %APPDATA%\\cloakbin. Config burn applies only to create.
Creating a paste on cloakbin.com sends the kind of client, e.g. claude-code/cli or person/cli,
and nothing about you or the paste. Off: DO_NOT_TRACK=1, or "track": false in config.json.
Non-TTY login prints its link and polls for approval; never opens a browser or prompts.
Exit codes: 0 success; 1 arguments, config, network, decryption or file error.
`;
}

function fail(msg) {
	throw new Error(msg);
}

function requirePassword(value) {
	if (value === '') fail('password cannot be empty');
	return value;
}

/**
 * An unknown argument as it may appear in an error message. A paste id can start with "-",
 * so `-Ab12#key` reaches the flag parser.
 * SECURITY: cut at "#" so a decryption key never reaches stderr.
 * @param {string} arg
 */
function shownFlag(arg) {
	const hash = arg.indexOf('#');
	return hash === -1 ? arg : arg.slice(0, hash);
}

/** Hand-rolled flag parser: supports --flag value and --flag=value */
function parseArgs(argv) {
	const flags = {
		expiry: undefined,
		burn: undefined,
		password: null,
		lang: null,
		host: undefined,
		save: null,
		force: false,
		anon: false,
		noBrowser: false,
		yes: false,
		limit: undefined,
		all: false,
		reason: undefined,
		json: false,
		help: false,
		version: false
	};
	const positionals = [];
	let i = 0;

	while (i < argv.length) {
		const arg = argv[i];

		if (arg === '--') {
			positionals.push(...argv.slice(i + 1));
			break;
		}

		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			let name, value;
			if (eq !== -1) {
				name = arg.slice(2, eq);
				value = arg.slice(eq + 1);
			} else {
				name = arg.slice(2);
				value = undefined;
			}

			switch (name) {
				case 'help':
					flags.help = true;
					break;
				case 'version':
					flags.version = true;
					break;
				case 'burn':
					flags.burn = true;
					break;
				case 'no-burn':
					flags.burn = false;
					break;
				case 'json':
					flags.json = true;
					break;
				case 'expiry':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--expiry requires a value');
					flags.expiry = value;
					break;
				case 'password':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--password requires a value');
					flags.password = requirePassword(value);
					break;
				case 'lang':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--lang requires a value');
					flags.lang = value;
					break;
				case 'host':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--host requires a value');
					try {
						flags.host = _validateHost(value);
					} catch (err) {
						fail(err.message);
					}
					break;
				case 'save':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined || value === '' || value.startsWith('--')) {
						fail('--save requires a value');
					}
					flags.save = value;
					break;
				case 'force':
					flags.force = true;
					break;
				case 'anon':
					flags.anon = true;
					break;
				case 'no-browser':
					flags.noBrowser = true;
					break;
				case 'yes':
					flags.yes = true;
					break;
				case 'all':
					flags.all = true;
					break;
				case 'reason':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--reason requires a value');
					flags.reason = value;
					break;
				case 'limit':
					value = value !== undefined ? value : argv[++i];
					if (value === undefined) fail('--limit requires a value');
					try {
						flags.limit = parseLimit(value);
					} catch (err) {
						fail(err.message);
					}
					break;
				default:
					fail(`unknown flag ${shownFlag(arg.slice(0, eq === -1 ? arg.length : eq))}`);
			}
			i++;
			continue;
		}

		if (arg.startsWith('-') && arg.length > 1 && arg !== '-') {
			// short flags: -e, -p, -h, -v (possibly clustered not supported for valued)
			const short = arg.slice(1);
			if (short === 'h') {
				flags.help = true;
				i++;
				continue;
			}
			if (short === 'v') {
				flags.version = true;
				i++;
				continue;
			}
			if (short === 'y') {
				flags.yes = true;
				i++;
				continue;
			}
			if (short === 'e') {
				const value = argv[++i];
				if (value === undefined) fail('-e requires a value');
				flags.expiry = value;
				i++;
				continue;
			}
			if (short === 'p') {
				const value = argv[++i];
				if (value === undefined) fail('-p requires a value');
				flags.password = requirePassword(value);
				i++;
				continue;
			}
			// multi-char short like -e7d not supported; treat as unknown
			fail(`unknown flag ${shownFlag(arg)} (for a paste id that starts with -, put -- before it)`);
		}

		positionals.push(arg);
		i++;
	}

	return { flags, positionals };
}

function readStdin() {
	return new Promise((resolve, reject) => {
		const chunks = [];
		process.stdin.on('data', (c) => chunks.push(c));
		process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
		process.stdin.on('error', reject);
	});
}

/**
 * @returns {Promise<{ content: Buffer, filename: string|null } | null>}
 * WHY a Buffer: reading as UTF-8 replaced every invalid byte with a 3-byte U+FFFD, so binary
 * files grew and came back corrupted.
 * filename is set only when input came from a real file argument (not `-` / stdin).
 */
async function readInput(positionals) {
	// priority: file arg > `-` > piped stdin
	const fileArg = positionals.find((p) => p !== 'get');
	// when command is create, positionals are just the file (if any)
	// caller passes only non-get positionals

	if (fileArg && fileArg !== '-') {
		try {
			const content = readFileSync(fileArg);
			return { content, filename: fileArg };
		} catch (err) {
			fail(`cannot read file: ${fileArg} (${err.message})`);
		}
	}

	if (fileArg === '-' || !process.stdin.isTTY) {
		const data = await readStdin();
		return { content: data, filename: null };
	}

	return null; // no input
}

// Error details are optional; a hostile body must not delay the status error indefinitely.
async function readErrorJson(res) {
	if (!res.body) return null;
	const reader = res.body.getReader();
	let timer;
	const deadline = new Promise((resolve) => {
		timer = setTimeout(() => resolve({ done: true }), 1000);
	});
	try {
		const chunks = [];
		let size = 0;
		while (true) {
			const { done, value } = await Promise.race([reader.read(), deadline]);
			if (done) break;
			size += value.byteLength;
			if (size > 16 * 1024) return null;
			chunks.push(value);
		}
		return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
	} finally {
		clearTimeout(timer);
		try {
			await reader.cancel();
		} finally {
			reader.releaseLock();
		}
	}
}

async function createPaste(plaintext, flags) {
	const buckets = await discoverExpiryBuckets(flags.host, UA);
	const resolved = resolveExpiry(flags.expiry, buckets);
	if (!resolved) {
		fail(
			`invalid expiry "${flags.expiry}" — use 1h|24h|7d|30d|1y or a duration like 2h30m, 3d, 1w2d`
		);
	}
	if (!flags.json && (resolved.snapped || resolved.capped)) {
		process.stderr.write(
			statusLine(
				'⏳',
				`expiry ${flags.expiry} → applied ${resolved.bucket} (server uses fixed buckets)`
			)
		);
	}
	flags.expiry = resolved.bucket;

	if (flags.lang != null && !LANG_RE.test(flags.lang)) {
		fail(`invalid --lang "${flags.lang}" — use 1-30 chars: letters, digits, _ or -`);
	}

	const enc = await encrypt(plaintext, { password: flags.password || undefined });

	const body = {
		content: enc.contentBase64,
		expiry: flags.expiry
	};
	if (enc.saltBase64) body.salt = enc.saltBase64;
	if (flags.burn) {
		body.burnAfterRead = true;
		// The server stores a hash of a proof derived from the key, so only a reader with the
		// key or password can burn the paste. Knowing the paste ID is not enough.
		body.authHash = (await deriveAccessProof(await pasteKeyBytes(enc, flags.password))).authHash;
	}
	if (flags.lang) body.language = flags.lang;

	const login = accountHeader(flags.host, flags);
	let res;
	try {
		const init = {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'User-Agent': UA,
				...login
			},
			signal: AbortSignal.timeout(30_000),
			body: JSON.stringify(body)
		};
		const url = `${flags.host}/api/paste`;
		const label = (origin) => clientHeader(origin, flags.client);
		if (login.Authorization) {
			Object.assign(init.headers, label(new URL(url).origin));
			res = await fetch(url, { ...init, redirect: redirectFor(login) });
		} else {
			// WHY not redirect: 'follow': fetch would take the label along to another server.
			res = await fetchWithRules(url, init, { headersFor: label });
		}
	} catch (err) {
		fail(`network error: ${err.message}`);
	}

	if (res.status !== 201) {
		let msg = `HTTP ${res.status}`;
		try {
			const j = await readErrorJson(res);
			if (j && j.error) msg = j.error;
			// The server's own hint points at the website; from the CLI, signing in is the fix.
			if (j && j.requiresAuth && !login.Authorization) {
				msg = `${msg.replace(/\s*Sign up[^.]*\.?$/i, '')} Sign in for a larger limit: cloakbin login`;
			}
		} catch {
			/* ignore */
		}
		fail(msg);
	}

	let data;
	try {
		data = await res.json();
	} catch {
		fail('invalid JSON in create response');
	}
	if (!data.id) fail('server response missing id');

	const url = shareUrl(flags.host, data.id, enc.keyBase64url);
	// WHY return instead of print: other commands reuse this and own their stdout.
	return { url, id: data.id, expiresAt: data.expiresAt ?? null, burn: flags.burn };
}

function printReceipt(receipt, flags) {
	if (flags.json) {
		process.stdout.write(JSON.stringify(receipt) + '\n');
	} else {
		process.stderr.write(statusLine('🔒', 'Encrypted locally — server only received ciphertext'));
		if (flags.password) {
			process.stderr.write('Password mode: recipient must supply the password to decrypt.\n');
		}
		process.stdout.write(receipt.url + '\n');
	}
}

function parsePasteRef(ref, defaultHost) {
	try {
		return parsePasteRefRaw(ref, defaultHost);
	} catch (err) {
		fail(err.message);
	}
}

/** Raw key bytes of a paste: the URL key, or the password's key at the current rounds. */
async function pasteKeyBytes({ keyBase64url, saltBase64 }, password) {
	if (password) return passwordKeyBytes(password, saltBase64);
	return keyFromBase64url(keyBase64url);
}

/**
 * A read or burn request. The MCP server sets flags.allowedOrigins, so there a redirect cannot
 * lead to a server the user did not choose. The other commands follow redirects as before.
 */
function fetchForRead(url, init, flags) {
	if (init.headers.Authorization || !flags.allowedOrigins) {
		return fetch(url, { ...init, redirect: redirectFor(init.headers) });
	}
	return fetchWithRules(url, init, {
		check: (origin) => {
			if (!flags.allowedOrigins.includes(origin)) {
				throw new Error(`the server redirects to ${origin}, which this server does not open`);
			}
		}
	});
}

async function burnPaste(host, id, access, flags) {
	const login = accountHeader(host, flags);
	let res;
	try {
		res = await fetchForRead(
			`${host}/api/paste/${encodeURIComponent(id)}/burn`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...login },
				signal: AbortSignal.timeout(30_000),
				body: JSON.stringify({ access })
			},
			flags
		);
	} catch (err) {
		fail(`network error: ${err.message}`);
	}
	if (res.status === 401) {
		let left = null;
		try {
			left = (await readErrorJson(res))?.attemptsLeft;
		} catch {
			/* ignore */
		}
		if (typeof left === 'number') {
			fail(
				`wrong password; the paste was kept. ${left} ${left === 1 ? 'try' : 'tries'} left before it is deleted`
			);
		}
		fail('wrong key for this paste; the paste was kept. Check the link');
	}
	if (res.status === 410) {
		let reason = null;
		try {
			reason = (await readErrorJson(res))?.reason;
		} catch {
			/* ignore */
		}
		// WHY the reason check: some servers also answer 410 for a paste that was already read
		if (reason === 'tooManyAttempts') {
			fail('too many wrong passwords; the paste was deleted unread');
		}
		fail('paste was already read and deleted');
	}
	if (res.status === 404) {
		await res.body?.cancel();
		fail('paste was already read and deleted');
	}
	if (res.status !== 200) {
		await res.body?.cancel();
		fail(`HTTP ${res.status}`);
	}
	try {
		return await res.json();
	} catch {
		fail('invalid JSON in burn response');
	}
}

async function getPaste(ref, flags) {
	if (flags.save && !flags.force && lstatSync(flags.save, { throwIfNoEntry: false })) {
		fail(`refusing to overwrite ${flags.save}; use --force`);
	}
	const staged = {
		tmp: flags.save ? `${flags.save}.${randomUUID()}.tmp` : null,
		fd: undefined,
		retained: false,
		burned: false
	};
	let created = false;
	try {
		if (staged.tmp) {
			try {
				staged.fd = openSync(staged.tmp, 'wx', 0o600);
				created = true;
				// Probe an actual write before consuming a one-read paste; keep the offset at zero.
				writeSync(staged.fd, '\0', 0);
				ftruncateSync(staged.fd, 0);
			} catch (err) {
				fail(`could not stage save to ${flags.save}; paste was not read: ${err.message}`);
			}
		}
		await readPaste(ref, flags, staged);
	} finally {
		try {
			if (staged.fd !== undefined) closeSync(staged.fd);
		} finally {
			if (created && !staged.retained && existsSync(staged.tmp)) unlinkSync(staged.tmp);
		}
	}
}

/** Fetch one paste, burn it when consented, and return the decrypted bytes. */
async function fetchPlaintext(ref, flags, staged = {}) {
	const { id, keyBase64url, host } = parsePasteRef(ref, flags.host);

	const login = accountHeader(host, flags);
	let res;
	try {
		res = await fetchForRead(
			`${host}/api/paste/${encodeURIComponent(id)}`,
			{
				method: 'GET',
				headers: { 'User-Agent': UA, ...login },
				signal: AbortSignal.timeout(30_000)
			},
			flags
		);
	} catch (err) {
		fail(`network error: ${err.message}`);
	}

	// An ended login should not stop you reading a paste anyone with the link can read.
	if (res.status === 401 && login.Authorization) {
		await res.body?.cancel();
		if (!flags.save) {
			process.stderr.write('Your login has ended (run cloakbin login); reading without it.\n');
		}
		return fetchPlaintext(ref, { ...flags, anon: true }, staged);
	}

	if (res.status === 404) {
		await res.body?.cancel();
		fail('paste not found or expired');
	}
	if (res.status !== 200) {
		let msg = `HTTP ${res.status}`;
		try {
			const j = await readErrorJson(res);
			if (j && j.error) msg = j.error;
		} catch {
			/* ignore */
		}
		fail(msg);
	}

	let data;
	try {
		data = await res.json();
	} catch {
		fail('invalid JSON in get response');
	}

	// Every check that can refuse the read runs before a burn. A burn deletes the paste, so
	// failing afterwards (missing key, no password, file already exists) would lose it.
	const hasPassword = !!data.hasPassword;
	if (hasPassword && !flags.password) {
		fail('this paste is password-protected; provide --password');
	}
	if (!hasPassword && !keyBase64url) {
		fail('missing #key in URL');
	}

	// A burn-after-read paste can be read once. Its content comes only from the burn
	// endpoint, which deletes the paste in the same step, so ask for explicit consent.
	if (data.burnAfterRead) {
		if (!flags.burn) {
			throw Object.assign(
				new Error(
					'this paste is burn-after-read; reading it deletes it. Re-run with --burn to read it.'
				),
				{ code: 'BURN_CONSENT' }
			);
		}
		const keyBytes = await pasteKeyBytes(
			{ keyBase64url, saltBase64: data.salt },
			hasPassword ? flags.password : null
		);
		const { access } = await deriveAccessProof(keyBytes);
		data = await burnPaste(host, id, access, flags);
		staged.burned = true;
	}

	let plaintext;
	try {
		if (hasPassword) {
			plaintext = await decrypt(data.content, {
				password: flags.password,
				saltBase64: data.salt,
				raw: true
			});
		} else {
			plaintext = await decrypt(data.content, { keyBase64url, raw: true });
		}
	} catch (err) {
		fail(err.message);
	}
	return plaintext;
}

async function readPaste(ref, flags, staged) {
	const plaintext = await fetchPlaintext(ref, flags, staged);
	if (flags.save) {
		// Hard links publish atomically; filesystems without them use exclusive creation.
		// Keep the completed temp file on publication failure: a burn cannot be retried.
		const { tmp, fd } = staged;
		let completed = false;
		try {
			writeFileSync(fd, plaintext);
			closeSync(fd);
			staged.fd = undefined;
			completed = true;
			if (flags.force) renameSync(tmp, flags.save);
			else {
				try {
					linkSync(tmp, flags.save);
				} catch (err) {
					if (!canCopyAfterLinkError(err)) throw err;
					const destination = openSync(flags.save, 'wx', 0o600);
					try {
						writeFileSync(destination, plaintext);
					} finally {
						closeSync(destination);
					}
				}
			}
		} catch (err) {
			staged.retained = staged.burned;
			const recovery = staged.retained
				? `; decrypted data retained at ${tmp}${completed ? '' : ' (possibly incomplete)'}`
				: '';
			fail(`could not save to ${flags.save}${recovery}: ${err.message}`);
		}
		const sha256 = createHash('sha256').update(plaintext).digest('hex');
		if (flags.json) {
			process.stdout.write(
				JSON.stringify({ saved: flags.save, bytes: plaintext.length, sha256 }) + '\n'
			);
		} else {
			process.stderr.write(
				`Saved to ${flags.save} (${plaintext.length} bytes, sha256 ${sha256.slice(0, 12)})\n`
			);
		}
	} else {
		// print plaintext exactly — no extra trailing newline beyond content
		process.stdout.write(plaintext);
	}
}

/** The saved login for this exact server, unless --anon. */
function accountHeader(host, flags) {
	return flags.anon ? {} : authHeader(host);
}

/**
 * SECURITY: a request that carries the login never follows a redirect, so the token cannot be
 * forwarded to another server, whatever the Node version does with headers on redirect.
 * @param {{ Authorization?: string }} login
 */
function redirectFor(login) {
	return login.Authorization ? 'error' : 'follow';
}

const say = (line) => process.stderr.write(line + '\n');

/** Only for a person at a terminal who did not pass --no-browser. */
function canOpenBrowser(flags) {
	return !flags.noBrowser && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY;
}

async function loginCommand(flags) {
	const token = await deviceLogin(flags.host, {
		ua: UA,
		say,
		open: canOpenBrowser(flags) ? openBrowser : undefined
	});
	saveToken(flags.host, token);
	const me = await whoami(flags.host, token, UA).catch(() => null);
	if (me) {
		say(
			statusLine(
				'✅',
				`Signed in as ${me.email} (${me.plan}, pastes up to ${formatSize(me.maxPasteBytes)})`
			).trimEnd()
		);
	} else {
		say(statusLine('✅', 'Signed in').trimEnd());
	}
}

async function whoamiCommand(flags) {
	const token = loadToken(flags.host);
	if (!token) {
		say(`Not signed in to ${flags.host}. Pastes are anonymous (run cloakbin login to sign in).`);
		return;
	}
	let me;
	try {
		me = await whoami(flags.host, token, UA);
	} catch (err) {
		fail(`could not check the login: ${err.message}`);
	}
	if (!me) {
		removeToken(flags.host, process.env, token);
		say(`Your login for ${flags.host} has ended. Run cloakbin login to sign in again.`);
		process.exit(1);
	}
	process.stdout.write(`${me.email}\n`);
	say(`Plan: ${me.plan}. Pastes up to ${formatSize(me.maxPasteBytes)}.`);
}

async function logoutCommand(flags) {
	const token = loadToken(flags.host);
	if (!token) {
		say(`Not signed in to ${flags.host}.`);
		return;
	}
	let ended = false;
	try {
		ended = await serverLogout(flags.host, token, UA);
	} catch {
		/* reported below */
	}
	removeToken(flags.host, process.env, token);
	if (ended) say('Signed out.');
	else
		say(
			'Signed out on this machine. The server could not be reached; the login ends when it expires.'
		);
}

/**
 * The saved login for a command that cannot work without one.
 * @param {string} host
 * @param {{ anon: boolean }} flags
 * @param {string} command
 */
function requireLogin(host, flags, command) {
	if (flags.anon) fail(`${command} needs your login; drop --anon`);
	const token = loadToken(host);
	if (!token) {
		const hostFlag = host === DEFAULT_HOST ? '' : ` --host ${host}`;
		fail(`not signed in to ${host}: run cloakbin login${hostFlag}`);
	}
	return token;
}

async function deleteCommand(ref, flags) {
	let target;
	try {
		target = deleteTarget(ref, flags.host);
	} catch (err) {
		fail(err.message);
	}
	const { host, id } = target;
	const token = requireLogin(host, flags, 'delete');
	let mode;
	try {
		mode = confirmMode({ yes: flags.yes, isTTY: !!process.stdin.isTTY && !!process.stderr.isTTY });
	} catch (err) {
		fail(err.message);
	}
	if (mode === 'ask') {
		const ok = await askYesNo(`Delete paste ${id} from ${host}? This cannot be undone. [y/N] `);
		if (!ok) fail('not deleted');
	}
	await deleteRemote({ host, token, ua: UA }, id);
	if (flags.json) process.stdout.write(JSON.stringify({ deleted: id, host }) + '\n');
	else say(statusLine('🗑️', `Deleted ${id}`).trimEnd());
}

async function listCommand(flags) {
	const token = requireLogin(flags.host, flags, 'list');
	const result = await listPastes(
		{ host: flags.host, token, ua: UA },
		{ limit: flags.limit ?? DEFAULT_LIMIT, all: flags.all }
	);
	if (flags.json) {
		process.stdout.write(JSON.stringify(result) + '\n');
		return;
	}
	if (result.pastes.length === 0) {
		say(`No pastes on ${flags.host}.`);
		return;
	}
	process.stdout.write(formatTable(result.pastes));
	if (result.nextCursor) say('More pastes on the server: add --all to list them all.');
}

/** Opens the report form. SECURITY: never posts anything; a person must send the report. */
async function reportCommand(ref, flags) {
	const { host, id } = pasteTarget(ref, flags.host);
	const reasons = await fetchReasons({ host, ua: UA });
	const choices = reasons.join(', ');
	let reason;
	if (flags.reason !== undefined) {
		reason = matchReason(flags.reason, reasons);
		if (!reason)
			fail(`unknown --reason ${JSON.stringify(shownFlag(flags.reason))}; use one of: ${choices}`);
	} else {
		if (!process.stdin.isTTY || !process.stderr.isTTY) {
			fail(`report needs --reason when it is not run in a terminal; use one of: ${choices}`);
		}
		reason = await askReason(reasons);
		if (!reason) fail('no reason given; nothing was opened');
	}
	const url = reportUrl(host, id, reason);
	if (flags.json) {
		process.stdout.write(JSON.stringify({ url, id, host, reason, submitted: false }) + '\n');
		return;
	}
	process.stdout.write(url + '\n');
	say('Not sent yet. Check the report on that page and submit it there.');
	if (reason !== 'child_abuse') say('The key is not included, so describe there what you saw.');
	if (canOpenBrowser(flags)) openBrowser(url);
}

const ACCOUNT_COMMANDS = { login: loginCommand, whoami: whoamiCommand, logout: logoutCommand };

/** Host precedence: --host > CLOAKBIN_HOST > config host > public server. */
function resolveHost(flagHost, config) {
	return _validateHost(
		flagHost ?? (process.env.CLOAKBIN_HOST || config.host || DEFAULT_HOST)
	).replace(/\/+$/, '');
}

// WHY a separate parser: run takes repeated --env flags and passes everything after -- to the
// command untouched. Both commands get the same host resolution and paste functions as the rest.
async function extraCommand(name) {
	const mod = await import(name === 'run' ? '../src/run.js' : '../src/mcp.js');
	const flags = mod.parseArgs(argv.slice(1));
	const config = await loadConfig();
	flags.host = resolveHost(flags.host, config);
	process.exitCode = await mod.main(flags, { config, createPaste, fetchPlaintext, VERSION });
}

async function main() {
	if (argv[0] === 'run' || argv[0] === 'mcp') return extraCommand(argv[0]);
	const { flags, positionals } = parseArgs(argv);
	jsonOutput = flags.json;

	if (flags.help) {
		process.stdout.write(usage());
		process.exit(0);
	}
	if (flags.version) {
		process.stdout.write(`cloakbin ${VERSION}\n`);
		process.exit(0);
	}

	const config = await loadConfig();
	flags.host = resolveHost(flags.host, config);

	const accountCommand = Object.hasOwn(ACCOUNT_COMMANDS, positionals[0])
		? ACCOUNT_COMMANDS[/** @type {keyof typeof ACCOUNT_COMMANDS} */ (positionals[0])]
		: undefined;
	// WHY: the command wins over a file with the same name, as in git. Upload such a file
	// with a path: cloakbin ./login
	if (accountCommand && positionals.length === 1) {
		if (flags.json) fail('--json is supported for create and get --save, not account commands');
		await accountCommand(flags);
		return;
	}

	if (positionals[0] === 'list') {
		if (positionals.length > 1) fail('usage: cloakbin list [--json] [--limit N] [--all]');
		await listCommand(flags);
		return;
	}

	if (positionals[0] === 'delete') {
		if (positionals.length !== 2) fail('usage: cloakbin delete <url-or-id> [--yes]');
		await deleteCommand(positionals[1], flags);
		return;
	}

	if (positionals[0] === 'report') {
		if (positionals.length !== 2) fail('usage: cloakbin report <url-or-id> [--reason <reason>]');
		await reportCommand(positionals[1], flags);
		return;
	}

	if (positionals[0] === 'get') {
		if (flags.json && !flags.save) fail('get --json requires --save');
		const ref = positionals[1];
		if (!ref) fail('usage: cloakbin get <url-or-id>');
		await getPaste(ref, flags);
		return;
	}

	// create mode
	flags.expiry ??= config.expiry ?? '7d';
	flags.burn ??= config.burn ?? false;
	flags.client = {
		via: 'cli',
		track: config.track,
		terminal: !!process.stdin.isTTY || !!process.stdout.isTTY
	};
	const input = await readInput(positionals);
	if (input === null) {
		fail('no input; supply a file or pipe content (see --help)');
	}
	if (input.content.length === 0) {
		fail('no input');
	}
	if (!flags.json && !isUtf8(input.content)) {
		process.stderr.write(
			'Note: binary input. `cloakbin get --save <file>` restores it byte for byte; the web page shows it as text.\n'
		);
	}

	// auto-detect language from real file when --lang not given
	if (flags.lang == null && input.filename) {
		const detected = detectLanguage(input.filename);
		if (detected != null && LANG_RE.test(detected)) {
			flags.lang = detected;
			if (!flags.json) {
				const ext = input.filename.includes('.')
					? input.filename.slice(input.filename.lastIndexOf('.'))
					: input.filename;
				process.stderr.write(statusLine('🎨', `language: ${detected} (auto-detected from ${ext})`));
			}
		}
	}

	printReceipt(await createPaste(input.content, flags), flags);
}

main().catch((err) => {
	const error = err.message || String(err);
	process.stderr.write(jsonOutput ? JSON.stringify({ error }) + '\n' : `Error: ${error}\n`);
	process.exitCode = 1;
});
