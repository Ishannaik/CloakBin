/**
 * Reads a file that a program, not a person, asked to share.
 * SECURITY: the caller may be acting on text it read somewhere, so this refuses files outside the
 * allowed folders and files that look like credentials. No argument turns that off.
 */
import {
	closeSync,
	constants,
	fstatSync,
	openSync,
	readlinkSync,
	readSync,
	realpathSync,
	statSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { configDir } from './auth.js';
import { findSecret, isSecretPath } from './secret-check.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function realOrNull(path) {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

function isInside(path, dir) {
	const rel = relative(dir, path);
	return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Folders whose files may be shared: --dir values, or the project folder, plus the temp folder.
 * @param {string[]} dirs --dir values
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]} real paths
 */
export function allowedDirs(dirs, env = process.env) {
	const roots = [];
	for (const dir of dirs) {
		const real = realOrNull(resolve(dir));
		if (!real || !statSync(real).isDirectory()) throw new Error(`--dir is not a folder: ${dir}`);
		roots.push(real);
	}
	if (dirs.length === 0) {
		const project = realOrNull(env.CLAUDE_PROJECT_DIR || process.cwd());
		const home = realOrNull(homedir()) ?? homedir();
		// WHY: some clients start servers in the home folder or in /. That is not a project, and
		// allowing it would open every personal file.
		if (project && !isInside(home, project)) roots.push(project);
	}
	for (const temp of process.platform === 'win32' ? [tmpdir()] : [tmpdir(), '/tmp']) {
		const real = realOrNull(temp);
		if (real && !roots.includes(real)) roots.push(real);
	}
	return roots;
}

/**
 * @param {string} path absolute path
 * @param {string[]} roots from allowedDirs
 * @returns {{ bytes: Buffer, realPath: string }}
 */
export function readShareableFile(path, roots) {
	if (!isAbsolute(path)) throw new Error('path must be absolute');
	const realPath = realOrNull(path);
	if (!realPath) throw new Error(`cannot read file: ${path}`);

	if (!roots.some((root) => isInside(realPath, root))) {
		throw new Error(
			`${path} is outside the folders this server may share from (${roots.join(', ')}). The user can allow another folder with --dir in the server's arguments`
		);
	}
	const ownConfig = realOrNull(configDir());
	// Both paths are checked, so neither a link to a secret nor a secret link name gets through.
	if (
		isSecretPath(resolve(path)) ||
		isSecretPath(realPath) ||
		(ownConfig && isInside(realPath, ownConfig))
	) {
		throw new Error(
			'not shared: this looks like a credential file. If the user wants to share it, they can run cloakbin <file> --burn --expiry 1h in their own terminal'
		);
	}

	const text = readText(realPath, path);
	const found = findSecret(text.string);
	if (found) {
		throw new Error(
			`not shared: line ${found.line} looks like it contains ${found.kind}. Share a copy without it, or ask the user to run cloakbin <file> in their own terminal`
		);
	}
	return { bytes: text.bytes, realPath };
}

/**
 * The path of the file that is open now, which can differ from the path that was checked if
 * something replaced the file or a parent folder in between.
 *
 * SECURITY: Linux tells us the path of the open file itself, so nothing can change under this
 * check. Node has no such call on other systems. There, the path is resolved again and must lead
 * to the same file. That stops a single swap, but not a process that swaps a folder several
 * times at exactly the right moments.
 * Not covered on any system: a hard link in the project to a file elsewhere. It is a normal
 * file with a second name, so only the checks of its name and content apply.
 */
function openedPath(fd, realPath) {
	if (process.platform === 'linux') return readlinkSync(`/proc/self/fd/${fd}`);
	const opened = fstatSync(fd, { bigint: true });
	const now = realpathSync(realPath);
	const named = statSync(now, { bigint: true });
	return opened.dev === named.dev && opened.ino === named.ino ? now : null;
}

function readText(realPath, shownPath) {
	let fd;
	try {
		// O_NONBLOCK: opening a named pipe must not hang the server. It is refused just below.
		fd = openSync(realPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	} catch (err) {
		throw new Error(`cannot read file: ${shownPath} (${err.code})`, { cause: err });
	}
	try {
		let opened = null;
		try {
			opened = openedPath(fd, realPath);
		} catch {
			/* cannot tell, so refuse below */
		}
		if (opened !== realPath) {
			throw new Error(`not shared: the file changed while it was being read: ${shownPath}`);
		}
		const stat = fstatSync(fd);
		if (!stat.isFile()) throw new Error(`not a regular file: ${shownPath}`);
		if (stat.size === 0) throw new Error(`file is empty: ${shownPath}`);
		if (stat.size > MAX_FILE_BYTES) {
			throw new Error(`file is too large (${stat.size} bytes, limit ${MAX_FILE_BYTES})`);
		}
		// Reads at most the size just checked, so a log that is still growing stays under the limit.
		const buffer = Buffer.alloc(stat.size);
		let length = 0;
		while (length < buffer.length) {
			const n = readSync(fd, buffer, length, buffer.length - length, null);
			if (n === 0) break;
			length += n;
		}
		const bytes = buffer.subarray(0, length);
		return { bytes, string: decodeText(bytes) };
	} finally {
		closeSync(fd);
	}
}

function decodeText(bytes) {
	const refuse = () =>
		new Error('not shared: the file is not UTF-8 text. The user can share it with cloakbin <file>');
	let string;
	try {
		string = utf8.decode(bytes);
	} catch {
		throw refuse();
	}
	// UTF-16 text can decode as UTF-8 with NULs in between, which would hide secrets from the check.
	if (string.includes('\0')) throw refuse();
	return string;
}
