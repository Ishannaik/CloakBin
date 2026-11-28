/**
 * Require an absolute http(s) URL for --host. Do not guess a scheme.
 * @param {string} value
 * @returns {string} the original value when valid
 * @throws {Error} when the value is missing a scheme or is not a URL
 */
export function validateHost(value) {
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new Error(
			`--host must be a valid URL with http:// or https:// scheme (got ${JSON.stringify(value)})`
		);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new Error(`--host must use http:// or https:// scheme (got ${JSON.stringify(value)})`);
	}
	return value;
}

// WHY: cloakbin.com serves pastes at /<id>, while the self-hosted web app serves them at /p/<id>.
const ROOT_PATH_ORIGINS = new Set(['https://cloakbin.com', 'https://www.cloakbin.com']);

/**
 * Build the share link that opens the paste page on the given host.
 * @param {string} host absolute http(s) URL of the server
 * @param {string} id paste id
 * @param {string} [keyBase64url] key for the URL fragment; omitted in password mode
 * @returns {string}
 */
export function shareUrl(host, id, keyBase64url) {
	const base = host.replace(/\/+$/, '');
	const path = ROOT_PATH_ORIGINS.has(new URL(host).origin) ? `/${id}` : `/p/${id}`;
	return keyBase64url ? `${base}${path}#${keyBase64url}` : `${base}${path}`;
}
