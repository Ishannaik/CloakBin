/**
 * cloakbin run: decrypt pastes into a command's environment, so the secret never appears in
 * this tool's output, in a file, or in the caller's command line.
 */
import { spawn } from 'node:child_process';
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

/** @param {string[]} args the arguments after `run` */
export function parseArgs(args) {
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
		if (seen.has(name)) throw new Error(`--env ${name} is given twice`);
		seen.add(name);
	}
	return flags;
}

/** NAME=<link>. The link is never echoed in errors: it holds the key. */
function parseEnv(spec) {
	const eq = spec.indexOf('=');
	const name = eq === -1 ? spec : spec.slice(0, eq);
	if (!NAME_RE.test(name)) {
		throw new Error(
			`invalid env var name ${JSON.stringify(name.slice(0, 64))}: use letters, digits and _, not starting with a digit`
		);
	}
	const link = eq === -1 ? '' : spec.slice(eq + 1);
	if (!link) throw new Error(`--env ${name} needs a link: --env ${name}=<link>`);
	return { name, link };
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

	const read = (link, burn) =>
		fetchPlaintext(link, {
			host: flags.host,
			password: flags.password,
			anon: flags.anon,
			burn,
			save: null
		});
	const values = new Map();
	const burnLinks = [];
	// Pass 1 reads every normal link and finds the burn links without deleting them.
	for (const { name, link } of flags.envs) {
		try {
			values.set(name, envValue(name, await read(link, false)));
		} catch (err) {
			if (err.code !== 'BURN_CONSENT') {
				throw new Error(`${name}: ${err.message}; the command was not started`, { cause: err });
			}
			burnLinks.push({ name, link });
		}
	}
	if (burnLinks.length && flags.keep) {
		throw new Error(
			`--keep: ${burnLinks.map((b) => b.name).join(', ')} ${burnLinks.length === 1 ? 'is a burn-after-read link' : 'are burn-after-read links'}; nothing was deleted and the command was not started`
		);
	}
	// Pass 2 reads the burn links. Each read deletes the paste.
	for (const { name, link } of burnLinks) {
		let bytes;
		try {
			bytes = await read(link, true);
		} catch (err) {
			throw new Error(`${name}: ${err.message}; the command was not started`, { cause: err });
		}
		process.stderr.write(
			`cloakbin: ${name} came from a burn-after-read link, which is now deleted. Running this again will fail.\n`
		);
		values.set(name, envValue(name, bytes));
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
				env: { ...process.env, ...Object.fromEntries(values) },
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
