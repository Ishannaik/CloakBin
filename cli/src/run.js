/**
 * cloakbin run: decrypt pastes into a command's environment, so the secret never appears in
 * this tool's output, in a file, or in the caller's command line.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants as fsConstants, lstatSync, statSync } from 'node:fs';
import { constants } from 'node:os';
import { validateHost } from './host.js';
import { parsePasteRef } from './paste-ref.js';
import { redactStream } from './redact.js';

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export const RUN_USAGE = `Usage: cloakbin run --env NAME=<link> [--env NAME2=<link2>] [flags] -- <command> [args...]

Fetches and decrypts each link, then runs the command with the values in its environment.
Nothing runs unless every link decrypts.

Flags:
  --env NAME=<link>     Put the paste behind <link> into env var NAME (repeatable)
  -p, --password <pw>   Password for password-protected links
  --keep                Refuse burn-after-read links instead of reading (and deleting) them
  --no-redact           Inherit the terminal directly; do not hide secret values in output
  --host <url>          Server for bare ids (links carry their own server)
  --anon                Do not use your login
  -h, --help            Show this help

The command's exit code is passed through. Exit 1 means cloakbin itself failed.
`;

/**
 * @param {string[]} args the arguments after `run`
 * @param {string} [platform]
 */
export function parseArgs(args, platform = process.platform) {
	const flags = {
		envs: [],
		password: null,
		keep: false,
		redact: true,
		host: undefined,
		anon: false,
		help: false,
		command: []
	};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') {
			flags.command = args.slice(i + 1);
			break;
		}
		const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
		const name = eq === -1 ? arg : arg.slice(0, eq);
		const value = () => {
			const v = eq === -1 ? args[++i] : arg.slice(eq + 1);
			if (v === undefined) throw new Error(`${name} requires a value`);
			return v;
		};
		switch (name) {
			case '--env':
				flags.envs.push(parseEnv(value()));
				break;
			case '-p':
			case '--password':
				flags.password = value();
				if (flags.password === '') throw new Error('password cannot be empty');
				break;
			case '--host':
				flags.host = validateHost(value());
				break;
			case '--keep':
				flags.keep = true;
				break;
			case '--no-redact':
				flags.redact = false;
				break;
			case '--anon':
				flags.anon = true;
				break;
			case '-h':
			case '--help':
				flags.help = true;
				break;
			default:
				throw new Error(
					arg.startsWith('-')
						? `unknown run flag ${name.split('#')[0]}`
						: `put the command after --: cloakbin run --env NAME=<link> -- ${arg.split('#')[0]}`
				);
		}
	}
	if (flags.help) return flags;
	if (flags.envs.length === 0) throw new Error('run needs at least one --env NAME=<link>');
	if (flags.command.length === 0) throw new Error('run needs a command after --');
	const seen = new Set();
	for (const { name } of flags.envs) {
		const key = envKey(name, platform);
		if (seen.has(key)) throw new Error(`--env ${name} is given twice`);
		seen.add(key);
	}
	return flags;
}

/** Windows treats env names that differ only in case as one name. */
const envKey = (name, platform) => (platform === 'win32' ? name.toUpperCase() : name);

/** NAME=<link>. The link is never echoed in errors: it holds the key. */
function parseEnv(spec) {
	const eq = spec.indexOf('=');
	// Without a name, the whole value is probably a link.
	if (eq === -1 && !NAME_RE.test(spec)) throw new Error('--env needs a name: --env NAME=<link>');
	const name = eq === -1 ? spec : spec.slice(0, eq);
	if (!NAME_RE.test(name)) {
		throw new Error(
			`invalid env var name ${JSON.stringify(name.split('#')[0].slice(0, 64))}: use letters, digits and _, not starting with a digit`
		);
	}
	const link = eq === -1 ? '' : spec.slice(eq + 1);
	if (!link) throw new Error(`--env ${name} needs a link: --env ${name}=<link>`);
	return { name, link };
}

const BATCH_FILE = /\.(cmd|bat)$/i;
/** Where Linux and macOS look for a command when PATH is not set. */
const DEFAULT_PATH = '/usr/bin:/bin';

/** A command with a folder in it is started as it is, without a search through PATH. */
const hasFolder = (command, platform) =>
	command.includes('/') || (platform === 'win32' && command.includes('\\'));

/**
 * Fail before a burn link is read when the command cannot start, so a typo does not use up a
 * burn-after-read link.
 * WHY batch files are refused: Windows starts them only through cmd.exe, which reads some
 * characters in arguments as commands. No quoting is safe for every batch file, so the user
 * chooses cmd explicitly.
 * @param {string} command
 * @param {Record<string, string | undefined>} env
 * @param {string} platform
 */
export function checkCommand(command, env, platform) {
	const windows = platform === 'win32';
	const batch = () =>
		new Error(
			`could not start ${command}: ${command} is a batch file, which Windows cannot start directly; no burn-after-read link was used. Run it through cmd: -- cmd /c ${command} ...`
		);
	if (windows && BATCH_FILE.test(command)) throw batch();

	const isProgram = (path) => {
		try {
			// lstat: Windows app aliases (such as python.exe) cannot be opened, only listed.
			if (windows) return !lstatSync(path).isDirectory();
			accessSync(path, fsConstants.X_OK);
			return statSync(path).isFile();
		} catch {
			return false;
		}
	};
	const direct = hasFolder(command, platform);
	const pathName = Object.keys(env).find((k) => envKey(k, platform) === 'PATH');
	const path = env[pathName] ?? (windows ? '' : DEFAULT_PATH);
	const dirs = direct
		? ['']
		: windows
			? // Windows allows quotes around a folder. Elsewhere a quote is part of the name.
				['.', ...path.split(';').map((d) => d.replace(/"/g, ''))]
			: path.split(':');
	// The names Windows tries: a name without a dot is never started as it is.
	const programs = windows
		? [...(/\.[^\\/]*$/.test(command) ? [command] : []), `${command}.com`, `${command}.exe`]
		: [command];
	// WHY no path.join: it drops `..` before the system can follow a symlink in the folder.
	const find = (names) =>
		dirs.some((dir) => names.some((name) => isProgram(direct ? name : `${dir || '.'}/${name}`)));
	if (find(programs)) return;
	if (windows && find([`${command}.cmd`, `${command}.bat`])) throw batch();
	throw new Error(
		`could not start ${command}: command not found; no burn-after-read link was used`
	);
}

/**
 * The command's environment: the inherited one, with the secrets on top.
 * WHY: on Windows, TOKEN and token are one variable and the inherited one could win.
 * @param {Record<string, string | undefined>} parent
 * @param {Map<string, string>} values
 * @param {string} platform
 */
export function childEnv(parent, values, platform) {
	const names = new Set([...values.keys()].map((name) => envKey(name, platform)));
	const kept = Object.entries(parent).filter(([name]) => !names.has(envKey(name, platform)));
	return { ...Object.fromEntries(kept), ...Object.fromEntries(values) };
}

/** Turn decrypted bytes into an env value, or explain why it cannot be one. */
function envValue(name, bytes) {
	let text;
	try {
		text = utf8.decode(bytes);
	} catch {
		throw new Error(`${name}: the paste is binary, so it cannot be an env var`);
	}
	// WHY: files and editors add a final newline that is not part of the secret.
	text = text.replace(/\r?\n$/, '');
	if (text === '') throw new Error(`${name}: the paste is empty`);
	if (text.includes('\0')) throw new Error(`${name}: the paste contains a NUL byte`);
	return text;
}

/**
 * @param {ReturnType<typeof parseArgs> & { host: string }} flags
 * @param {{ fetchPlaintext: (ref: string, flags: object) => Promise<Uint8Array> }} deps
 * @returns {Promise<number>} the exit code
 */
export async function main(flags, { fetchPlaintext }) {
	if (flags.help) {
		process.stdout.write(RUN_USAGE);
		return 0;
	}
	// Check every link before the first request, so a typo cannot follow a burn.
	for (const { name, link } of flags.envs) {
		try {
			parsePasteRef(link, flags.host);
		} catch {
			throw new Error(`${name}: not a valid paste link`);
		}
	}

	const { platform } = process;
	const [command] = flags.command;
	const pathName = flags.envs.map(({ name }) => name).find((n) => envKey(n, platform) === 'PATH');
	// A PATH that comes from a paste is not known yet, and only a bare command depends on it.
	const needsPastedPath = pathName !== undefined && !hasFolder(command, platform);
	if (!needsPastedPath) checkCommand(command, process.env, platform);

	const read = (link, burn) =>
		fetchPlaintext(link, {
			host: flags.host,
			password: flags.password,
			anon: flags.anon,
			burn,
			save: null
		});
	const values = new Map();
	/** One entry per burn paste, with every name that uses it: it can be read only once. */
	const burnPastes = new Map();
	// Pass 1 reads every normal link and finds the burn links without deleting them.
	for (const { name, link } of flags.envs) {
		try {
			values.set(name, envValue(name, await read(link, false)));
		} catch (err) {
			if (err.code !== 'BURN_CONSENT') {
				throw new Error(`${name}: ${err.message}; the command was not started`, { cause: err });
			}
			const { id, host, keyBase64url } = parsePasteRef(link, flags.host);
			const paste = `${new URL(host).origin.replace('://www.cloakbin.com', '://cloakbin.com')} ${id}`;
			const known = burnPastes.get(paste);
			if (!known) burnPastes.set(paste, { names: [name], link, keyBase64url });
			else if (known.keyBase64url === keyBase64url) known.names.push(name);
			else {
				throw new Error(
					`${known.names[0]} and ${name} name the same burn-after-read paste with different keys; nothing was deleted and the command was not started`,
					{ cause: err }
				);
			}
		}
	}
	const burnNames = [...burnPastes.values()].flatMap((b) => b.names);
	if (burnNames.length && flags.keep) {
		throw new Error(
			`--keep: ${burnNames.join(', ')} ${burnNames.length === 1 ? 'is a burn-after-read link' : 'are burn-after-read links'}; nothing was deleted and the command was not started`
		);
	}
	if (needsPastedPath) {
		if (burnNames.includes(pathName)) {
			throw new Error(
				`${pathName} is a burn-after-read link, so ${command} cannot be checked before the link is used; nothing was deleted and the command was not started. Give the full path of the command, or use a normal link for ${pathName}`
			);
		}
		checkCommand(command, childEnv(process.env, values, platform), platform);
	}
	// Pass 2 reads the burn links. Each read deletes the paste.
	for (const { names, link } of burnPastes.values()) {
		const shown = names.join(', ');
		let bytes;
		try {
			bytes = await read(link, true);
		} catch (err) {
			throw new Error(`${shown}: ${err.message}; the command was not started`, { cause: err });
		}
		process.stderr.write(
			`cloakbin: ${shown} came from a burn-after-read link, which is now deleted. Running this again will fail.\n`
		);
		for (const name of names) values.set(name, envValue(name, bytes));
	}

	return spawnWithSecrets(flags, values);
}

function spawnWithSecrets(flags, values) {
	const [command, ...args] = flags.command;
	const secrets = [...values].map(([name, value]) => ({ name, value }));
	return new Promise((resolve, reject) => {
		let child;
		try {
			child = spawn(command, args, {
				env: childEnv(process.env, values, process.platform),
				stdio: flags.redact ? ['inherit', 'pipe', 'pipe'] : 'inherit'
			});
		} catch (err) {
			reject(new Error(`could not start ${command}: ${err.message}`));
			return;
		}
		if (flags.redact) {
			child.stdout.pipe(redactStream(secrets)).pipe(process.stdout, { end: false });
			child.stderr.pipe(redactStream(secrets)).pipe(process.stderr, { end: false });
		}
		// WHY: in a terminal, Ctrl-C already reaches the child, so a second SIGINT is not sent.
		// Without a terminal, SIGINT reaches only this process and is passed on.
		const forward = (signal) => () => child.kill(signal);
		const handlers = {
			SIGINT: process.stdin.isTTY ? () => {} : forward('SIGINT'),
			SIGTERM: forward('SIGTERM'),
			SIGHUP: forward('SIGHUP')
		};
		for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
		const cleanup = () => {
			for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
		};
		child.on('error', (err) => {
			cleanup();
			reject(new Error(`could not start ${command}: ${err.message}`));
		});
		child.on('close', (code, signal) => {
			cleanup();
			resolve(code ?? 128 + (constants.signals[signal] ?? 0));
		});
	});
}
