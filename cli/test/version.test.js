/**
 * --version and the User-Agent must match the published package.
 * Run: node test/version.test.js
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

it('prints the version in package.json', () => {
	const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
	const out = execFileSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
	assert.ok(out.trim().endsWith(version), out);
});
