/**
 * A path that changes between the check and the open must not share another file.
 * Run: node test/share-file.test.js
 */
import assert from 'node:assert/strict';
import fs, {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShareableFile } from '../src/share-file.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'cloakbin-share-')));
const project = join(base, 'project');
const outside = join(base, 'outside');
const logs = join(project, 'logs');
const path = join(logs, 'log.txt');
const realOpen = fs.openSync;
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
let passed = 0;
let failed = 0;

function reset() {
	rmSync(project, { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
	mkdirSync(logs, { recursive: true });
	mkdirSync(outside);
	writeFileSync(path, 'inside');
	writeFileSync(join(project, '.env'), 'A=1');
	writeFileSync(join(outside, 'log.txt'), 'outside');
}

/** Runs `swap` after the checks passed, right before the file is opened. */
function readWithSwap(swap) {
	fs.openSync = (...args) => {
		swap();
		return realOpen(...args);
	};
	syncBuiltinESMExports();
	try {
		return readShareableFile(path, [project]);
	} finally {
		fs.openSync = realOpen;
		syncBuiltinESMExports();
	}
}

const swaps = {
	'the parent folder becomes a link to another folder': () => {
		rmSync(logs, { recursive: true });
		symlinkSync(outside, logs);
	},
	'the file becomes a link to a file outside': () => {
		rmSync(path);
		symlinkSync(join(outside, 'log.txt'), path);
	},
	'the file becomes a link to a credential file inside': () => {
		rmSync(path);
		symlinkSync(join(project, '.env'), path);
	}
};

try {
	// "other" is the check for systems where Node cannot ask for the path of an open file.
	for (const system of [process.platform, 'other']) {
		Object.defineProperty(process, 'platform', { ...platform, value: system });
		for (const [name, swap] of Object.entries(swaps)) {
			reset();
			try {
				assert.equal(readShareableFile(path, [project]).bytes.toString(), 'inside');
				assert.throws(() => readWithSwap(swap), /changed while it was being read/);
				passed++;
				console.log(`  ok  ${system}: ${name}`);
			} catch (err) {
				failed++;
				console.error(`  FAIL ${system}: ${name}\n       ${err.message}`);
			}
		}
	}
} finally {
	Object.defineProperty(process, 'platform', platform);
	rmSync(base, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
