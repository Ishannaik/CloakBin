import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir } from './auth.js';
import { resolveExpiry } from './duration.js';
import { validateHost } from './host.js';

/**
 * Load optional create defaults from the same directory as credentials.json.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<{ host?: string, burn?: boolean, expiry?: string, track?: boolean }>}
 */
export async function loadConfig(env = process.env) {
	let text;
	try {
		text = await readFile(join(configDir(env), 'config.json'), 'utf8');
	} catch (err) {
		if (err.code === 'ENOENT') return {};
		throw new Error(`Unable to read config.json (${err.code || 'I/O error'})`, { cause: err });
	}

	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error('Invalid config.json: expected valid JSON');
	}
	if (data === null || typeof data !== 'object' || Array.isArray(data)) {
		throw new Error('Invalid config.json: expected an object');
	}

	/** @type {{ host?: string, burn?: boolean, expiry?: string, track?: boolean }} */
	const config = {};
	if (data.host !== undefined) {
		if (typeof data.host !== 'string') {
			throw new Error('Invalid config.json: host must be a string');
		}
		try {
			config.host = validateHost(data.host);
		} catch {
			// validateHost includes its input; do not disclose configuration contents.
			throw new Error('Invalid config.json: host must be an absolute http(s) URL');
		}
	}
	if (data.burn !== undefined) {
		if (typeof data.burn !== 'boolean') {
			throw new Error('Invalid config.json: burn must be a boolean');
		}
		config.burn = data.burn;
	}
	if (data.track !== undefined) {
		if (typeof data.track !== 'boolean') {
			throw new Error('Invalid config.json: track must be a boolean');
		}
		config.track = data.track;
	}
	if (data.expiry !== undefined) {
		if (typeof data.expiry !== 'string' || !resolveExpiry(data.expiry)) {
			throw new Error('Invalid config.json: expiry must be a valid duration string');
		}
		config.expiry = data.expiry;
	}
	return config;
}
