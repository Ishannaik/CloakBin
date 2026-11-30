#!/usr/bin/env node

import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import {
	encrypt,
	decrypt,
	deriveAccessProof,
	keyFromBase64url,
	passwordKeyBytes
} from '../src/crypto.js';
import { detectLanguage } from '../src/lang-detect.js';
import { resolveExpiry } from '../src/duration.js';
import { shareUrl, validateHost as _validateHost } from '../src/host.js';
import { parsePasteRef as parsePasteRefRaw } from '../src/paste-ref.js';
import { statusLine } from '../src/status.js';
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

const VERSION = '0.1.0';
const DEFAULT_HOST = 'https://cloakbin.com';
const LANG_RE = /^[a-zA-Z0-9_-]{1,30}$/;
const UA = `cloakbin-cli/${VERSION}`;

function usage() {
	return `cloakbin — zero-knowledge encrypted pastebin CLI

Usage:
  cloakbin [file] [flags]          Encrypt and upload (file, -, or stdin)
  cloakbin get <url-or-id> [flags] Fetch and decrypt a paste
  cat file | cloakbin [flags]      Encrypt from pipe
  cloakbin login                   Sign in, so your pastes use your account's limits
  cloakbin whoami                  Show the signed-in account and its paste size limit
  cloakbin logout                  Sign out on this machine and on the server

Flags:
  -e, --expiry <bucket|duration>   Expiry: 1h|24h|7d|30d|1y or e.g. 2h30m, 3d (default: 7d)
      --burn                       Create: burn after the first read. Get: confirm reading
                                   a burn-after-read paste, which deletes it
  -p, --password <pw>              Password-protect (no key in URL)
      --lang <language>            Syntax language hint (auto-detected from file ext)
      --host <url>                 API host (default: https://cloakbin.com)
      --save <file>                Write decrypted output to a file instead of stdout
      --force                      Overwrite an existing file when used with --save
      --anon                       Do not use your login for this command
      --no-browser                 login: print the link instead of opening a browser
  -h, --help                       Show help
  -v, --version                    Show version
`;
}

function fail(msg) {
	process.stderr.write(`Error: ${msg}\n`);
	process.exit(1);
}

function requirePassword(value) {
	if (value === '') fail('password cannot be empty');
	return value;
}

/** Hand-rolled flag parser: supports --flag value and --flag=value */
function parseArgs(argv) {
	const flags = {
		expiry: '7d',
		burn: false,
		password: null,
		lang: null,
		host: DEFAULT_HOST,
		save: null,
		force: false,
		anon: false,
		noBrowser: false,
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
				default:
					fail(`unknown flag --${name}`);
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
			fail(`unknown flag -${short}`);
		}

		positionals.push(arg);
		i++;
	}

	// strip trailing slash from host
	flags.host = flags.host.replace(/\/+$/, '');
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

async function createPaste(plaintext, flags) {
	const resolved = resolveExpiry(flags.expiry);
	if (!resolved) {
		fail(
			`invalid expiry "${flags.expiry}" — use 1h|24h|7d|30d|1y or a duration like 2h30m, 3d, 1w2d`
		);
	}
	if (resolved.snapped || resolved.capped) {
		process.stderr.write(
			statusLine(
				'⏳',
				`expiry ${flags.expiry} → applied ${resolved.bucket} (free tier uses fixed buckets; exact expiry is a premium feature)`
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
		res = await fetch(`${flags.host}/api/paste`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'User-Agent': UA,
				...login
			},
			redirect: redirectFor(login),
			body: JSON.stringify(body)
		});
	} catch (err) {
		fail(`network error: ${err.message}`);
	}

	if (res.status !== 201) {
		let msg = `HTTP ${res.status}`;
		try {
			const j = await res.json();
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

	process.stderr.write(statusLine('🔒', 'Encrypted locally — server only received ciphertext'));
	if (flags.password) {
		process.stderr.write('Password mode: recipient must supply the password to decrypt.\n');
	}
	process.stdout.write(url + '\n');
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

async function burnPaste(host, id, access, flags) {
	const login = accountHeader(host, flags);
	let res;
	try {
		res = await fetch(`${host}/api/paste/${encodeURIComponent(id)}/burn`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...login },
			redirect: redirectFor(login),
			body: JSON.stringify({ access })
		});
	} catch (err) {
		fail(`network error: ${err.message}`);
	}
	if (res.status === 401) {
		let left = null;
		try {
			left = (await res.json()).attemptsLeft;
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
			reason = (await res.json()).reason;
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
		fail('paste was already read and deleted');
	}
	if (res.status !== 200) fail(`HTTP ${res.status}`);
	try {
		return await res.json();
	} catch {
		fail('invalid JSON in burn response');
	}
}

async function getPaste(ref, flags) {
	const { id, keyBase64url, host } = parsePasteRef(ref, flags.host);

	const login = accountHeader(host, flags);
	let res;
	try {
		res = await fetch(`${host}/api/paste/${encodeURIComponent(id)}`, {
			method: 'GET',
			headers: { 'User-Agent': UA, ...login },
			redirect: redirectFor(login)
		});
	} catch (err) {
		fail(`network error: ${err.message}`);
	}

	// An ended login should not stop you reading a paste anyone with the link can read.
	if (res.status === 401 && login.Authorization) {
		process.stderr.write('Your login has ended (run cloakbin login); reading without it.\n');
		return getPaste(ref, { ...flags, anon: true });
	}

	if (res.status === 404) {
		fail('paste not found or expired');
	}
	if (res.status !== 200) {
		let msg = `HTTP ${res.status}`;
		try {
			const j = await res.json();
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
	if (flags.save && existsSync(flags.save) && !flags.force) {
		fail(`refusing to overwrite ${flags.save}; use --force`);
	}

	// A burn-after-read paste can be read once. Its content comes only from the burn
	// endpoint, which deletes the paste in the same step, so ask for explicit consent.
	if (data.burnAfterRead) {
		if (!flags.burn) {
			fail('this paste is burn-after-read; reading it deletes it. Re-run with --burn to read it.');
		}
		const keyBytes = await pasteKeyBytes(
			{ keyBase64url, saltBase64: data.salt },
			hasPassword ? flags.password : null
		);
		const { access } = await deriveAccessProof(keyBytes);
		data = await burnPaste(host, id, access, flags);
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

	if (flags.save) {
		if (existsSync(flags.save) && !flags.force) {
			fail(`refusing to overwrite ${flags.save}; use --force`);
		}
		// Write to a temp file and rename into place so a mid-write failure
		// (disk full, quota, signal) never leaves a truncated file at the
		// destination, and so the check-then-write has no TOCTOU window.
		const tmp = `${flags.save}.${process.pid}.tmp`;
		try {
			writeFileSync(tmp, plaintext);
			renameSync(tmp, flags.save);
		} catch (err) {
			try {
				unlinkSync(tmp);
			} catch {
				/* best effort */
			}
			fail(err.message);
		}
		process.stderr.write(`Saved to ${flags.save}\n`);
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

async function loginCommand(flags) {
	const token = await deviceLogin(flags.host, {
		ua: UA,
		say,
		open: flags.noBrowser || !process.stderr.isTTY ? undefined : openBrowser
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

const ACCOUNT_COMMANDS = { login: loginCommand, whoami: whoamiCommand, logout: logoutCommand };

async function main() {
	const { flags, positionals } = parseArgs(process.argv.slice(2));

	if (flags.help) {
		process.stdout.write(usage());
		process.exit(0);
	}
	if (flags.version) {
		process.stdout.write(`cloakbin ${VERSION}\n`);
		process.exit(0);
	}

	const accountCommand = Object.hasOwn(ACCOUNT_COMMANDS, positionals[0])
		? ACCOUNT_COMMANDS[/** @type {keyof typeof ACCOUNT_COMMANDS} */ (positionals[0])]
		: undefined;
	// WHY: the command wins over a file with the same name, as in git. Upload such a file
	// with a path: cloakbin ./login
	if (accountCommand && positionals.length === 1) {
		await accountCommand(flags);
		return;
	}

	if (positionals[0] === 'get') {
		const ref = positionals[1];
		if (!ref) fail('usage: cloakbin get <url-or-id>');
		await getPaste(ref, flags);
		return;
	}

	// create mode
	const input = await readInput(positionals);
	if (input === null) {
		process.stderr.write(usage());
		process.exit(1);
	}
	if (input.content.length === 0) {
		fail('no input');
	}
	if (!isUtf8(input.content)) {
		process.stderr.write(
			'Note: binary input. `cloakbin get --save <file>` restores it byte for byte; the web page shows it as text.\n'
		);
	}

	// auto-detect language from real file when --lang not given
	if (flags.lang == null && input.filename) {
		const detected = detectLanguage(input.filename);
		if (detected != null && LANG_RE.test(detected)) {
			flags.lang = detected;
			const ext = input.filename.includes('.')
				? input.filename.slice(input.filename.lastIndexOf('.'))
				: input.filename;
			process.stderr.write(statusLine('🎨', `language: ${detected} (auto-detected from ${ext})`));
		}
	}

	await createPaste(input.content, flags);
}

main().catch((err) => {
	fail(err.message || String(err));
});
