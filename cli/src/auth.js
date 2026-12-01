/**
 * Account sign-in for the CLI (`cloakbin login`, `logout`, `whoami`).
 *
 * Login uses the OAuth device flow: the CLI asks the server for a short code, you approve it
 * in your browser while signed in, and the CLI receives a token. Pastes created after that
 * count against your account's limits instead of the anonymous ones.
 *
 * Tokens are stored per server origin in `credentials.json` inside the config directory,
 * readable only by you (mode 600). A token is sent only to the exact origin it came from.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLIENT_ID = 'cloakbin-cli';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const USER_CODE = /^[A-Za-z0-9-]{4,16}$/;
// Characters a shell or cmd.exe could read as syntax. Such a URL is printed but not opened.
const UNSAFE_FOR_OPENER = /[\s"'`^&|<>%!$;(){}\\]/;

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ token: string, savedAt: string }} SavedLogin */
/** @typedef {Record<string, SavedLogin>} Credentials */
/**
 * @typedef {object} DeviceResponse
 * @property {string} [device_code]
 * @property {string} [user_code]
 * @property {string} [verification_uri_complete]
 * @property {number} [interval]
 * @property {number} [expires_in]
 * @property {string} [access_token]
 * @property {string} [error]
 * @property {string} [error_description]
 */
/** @typedef {{ email: string, plan: string, maxPasteBytes: number }} Account */

/**
 * Where credentials.json lives. CLOAKBIN_CONFIG_DIR overrides it.
 * @param {Env} [env]
 * @param {string} [platform]
 * @returns {string}
 */
export function configDir(env = process.env, platform = process.platform) {
	if (env.CLOAKBIN_CONFIG_DIR) return env.CLOAKBIN_CONFIG_DIR;
	if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'cloakbin');
	return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'cloakbin');
}

/** @param {Env} env */
const credentialsPath = (env) => join(configDir(env), 'credentials.json');

/**
 * The origin a token belongs to, or null when a token must never be sent there.
 * SECURITY: tokens travel only over https, except to this machine (local development).
 * @param {string} host
 * @returns {string|null}
 */
export function tokenOrigin(host) {
	/** @type {URL} */
	let url;
	try {
		url = new URL(host);
	} catch {
		return null;
	}
	if (url.protocol === 'https:') return url.origin;
	if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.origin;
	return null;
}

/**
 * @param {Env} env
 * @returns {Credentials}
 */
function readAll(env) {
	const path = credentialsPath(env);
	if (!existsSync(path)) return {};
	try {
		/** @type {unknown} */
		const data = JSON.parse(readFileSync(path, 'utf8'));
		return data && typeof data === 'object' && !Array.isArray(data)
			? /** @type {Credentials} */ (data)
			: {};
	} catch {
		return {};
	}
}

/**
 * @param {Credentials} data
 * @param {Env} env
 */
function writeAll(data, env) {
	const dir = configDir(env);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = credentialsPath(env);
	// WHY write-then-rename: a crash mid-write never leaves a half-written credentials file.
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
	renameSync(tmp, path);
	// The mode option only applies to new files; make sure an older file is private too.
	chmodSync(path, 0o600);
}

/**
 * The saved token for this server, or null.
 * @param {string} host
 * @param {Env} [env]
 * @returns {string|null}
 */
export function loadToken(host, env = process.env) {
	const origin = tokenOrigin(host);
	if (!origin) return null;
	const entry = readAll(env)[origin];
	return entry && typeof entry.token === 'string' ? entry.token : null;
}

/**
 * @param {string} host
 * @param {string} token
 * @param {Env} [env]
 */
export function saveToken(host, token, env = process.env) {
	const origin = tokenOrigin(host);
	if (!origin) throw new Error(`refusing to store a login for ${host}: use https`);
	const data = readAll(env);
	data[origin] = { token, savedAt: new Date().toISOString() };
	writeAll(data, env);
}

/**
 * Forget the token for this server. Returns true when one was removed.
 * @param {string} host
 * @param {Env} [env]
 * @param {string} [onlyIf] remove only when the saved token is still this one
 * @returns {boolean}
 */
export function removeToken(host, env = process.env, onlyIf = undefined) {
	const origin = tokenOrigin(host);
	if (!origin) return false;
	const data = readAll(env);
	if (!(origin in data)) return false;
	// WHY: another `cloakbin login` may have saved a newer login while we waited on the server
	if (onlyIf !== undefined && data[origin].token !== onlyIf) return false;
	delete data[origin];
	writeAll(data, env);
	return true;
}

/**
 * `Authorization` header for this server, or an empty object when not signed in.
 * @param {string} host
 * @param {Env} [env]
 * @returns {{ Authorization?: string }}
 */
export function authHeader(host, env = process.env) {
	const token = loadToken(host, env);
	return token ? { Authorization: `Bearer ${token}` } : {};
}

/** @param {number} ms @returns {Promise<void>} */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Best effort: open a URL in the default browser. Failure is fine, the URL is printed too.
 * @param {string} url
 */
export function openBrowser(url) {
	if (!/^https?:\/\//.test(url) || UNSAFE_FOR_OPENER.test(url)) return;
	// WHY rundll32 on Windows: `cmd /c start` parses the URL as a command line.
	/** @type {[string, string[]]} */
	const [cmd, args] =
		process.platform === 'darwin'
			? ['open', [url]]
			: process.platform === 'win32'
				? ['rundll32', ['url.dll,FileProtocolHandler', url]]
				: ['xdg-open', [url]];
	try {
		const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
		child.on('error', () => {});
		child.unref();
	} catch {
		/* the URL is already on screen */
	}
}

/**
 * @param {string} url
 * @param {Record<string, string>} body
 * @param {string} ua
 * @returns {Promise<Response>}
 */
async function postJson(url, body, ua) {
	return fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
		// SECURITY: a redirect would resend the body (the device code) to another server
		redirect: 'error',
		signal: AbortSignal.timeout(30_000),
		body: JSON.stringify(body)
	});
}

/**
 * @param {Response} res
 * @returns {Promise<DeviceResponse>}
 */
async function jsonOrEmpty(res) {
	try {
		return await res.json();
	} catch {
		return {};
	}
}

/**
 * Run the device login against `host`. Returns the token.
 * @param {string} host
 * @param {{ ua: string, say: (line: string) => void, open?: (url: string) => void,
 *           wait?: (ms: number) => Promise<void> }} io
 * @returns {Promise<string>}
 */
export async function deviceLogin(host, { ua, say, open, wait = sleep }) {
	if (!tokenOrigin(host)) throw new Error(`login needs an https server (got ${host})`);

	const start = await postJson(`${host}/api/auth/device/code`, { client_id: CLIENT_ID }, ua);
	if (start.status === 404 || start.status === 405) {
		throw new Error(`${host} does not support signing in from the CLI.`);
	}
	if (start.status === 429) throw new Error('too many login attempts; try again in an hour');
	if (!start.ok) {
		const j = await jsonOrEmpty(start);
		throw new Error(
			j.error_description || j.error || `could not start login (HTTP ${start.status})`
		);
	}
	const code = await jsonOrEmpty(start);
	const deviceCode = code.device_code;
	const userCode = code.user_code;
	if (!deviceCode || !userCode) throw new Error('server sent an invalid login response');

	// SECURITY: the link is built here from --host and a plain code. The server's own
	// verification_uri_complete is ignored, so a server cannot put anything into the URL
	// that is printed or handed to the system browser opener.
	if (!USER_CODE.test(userCode)) throw new Error('server sent an invalid login code');
	const link = `${host}/device?user_code=${encodeURIComponent(userCode)}`;
	const shown = userCode.length === 8 ? `${userCode.slice(0, 4)}-${userCode.slice(4)}` : userCode;

	say(`Your code: ${shown}`);
	say(`Approve it here: ${link}`);
	if (open) open(link);
	say('Waiting for approval...');

	let interval = Math.max(1, Number(code.interval) || 5) * 1000;
	const deadline = Date.now() + Math.max(60, Number(code.expires_in) || 600) * 1000;
	while (Date.now() < deadline) {
		await wait(interval);
		/** @type {Response} */
		let res;
		try {
			res = await postJson(
				`${host}/api/auth/device/token`,
				{ grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLIENT_ID },
				ua
			);
		} catch {
			continue; // a dropped poll is not fatal; try again next interval
		}
		const j = await jsonOrEmpty(res);
		if (res.ok && typeof j.access_token === 'string') return j.access_token;
		switch (j.error) {
			case 'authorization_pending':
				continue;
			case 'slow_down':
				interval += 5000; // RFC 8628: add 5 seconds
				continue;
			case 'access_denied':
				throw new Error('login was denied in the browser');
			case 'expired_token':
				throw new Error('the code expired; run cloakbin login again');
			default:
				if (res.status === 429) {
					interval += 5000;
					continue;
				}
				throw new Error(j.error_description || j.error || `login failed (HTTP ${res.status})`);
		}
	}
	throw new Error('the code expired; run cloakbin login again');
}

/**
 * Who the saved token belongs to. Returns null when the server says it is no longer valid.
 * @param {string} host
 * @param {string} token
 * @param {string} ua
 * @returns {Promise<Account | null>}
 */
export async function whoami(host, token, ua) {
	const res = await fetch(`${host}/api/cli/session`, {
		headers: { Authorization: `Bearer ${token}`, 'User-Agent': ua },
		redirect: 'error',
		signal: AbortSignal.timeout(30_000)
	});
	if (res.status === 401) return null;
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return /** @type {Promise<Account>} */ (res.json());
}

/**
 * End the session on the server. Network errors are the caller's to report.
 * @param {string} host
 * @param {string} token
 * @param {string} ua
 * @returns {Promise<boolean>}
 */
export async function serverLogout(host, token, ua) {
	const res = await fetch(`${host}/api/cli/session`, {
		method: 'DELETE',
		headers: { Authorization: `Bearer ${token}`, 'User-Agent': ua },
		redirect: 'error',
		signal: AbortSignal.timeout(30_000)
	});
	return res.status === 204 || res.status === 401;
}

/**
 * 524288 → "512 KB", 10485760 → "10 MB"
 * @param {number} bytes
 * @returns {string}
 */
export function formatSize(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) return 'unknown';
	if (bytes >= 1024 * 1024) return `${+(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${Math.round(bytes / 1024)} KB`;
}
