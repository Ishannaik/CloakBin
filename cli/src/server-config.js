import { BUCKETS, parseDuration } from './duration.js';

const MAX_CONFIG_BYTES = 16 * 1024;

/** Discover public expiry buckets; older or unavailable servers use built-in defaults. */
export async function discoverExpiryBuckets(host, ua) {
	try {
		const response = await fetch(`${host}/api/config`, {
			headers: { 'User-Agent': ua },
			signal: AbortSignal.timeout(5000),
			redirect: 'error',
			credentials: 'omit'
		});
		if (
			response.status !== 200 ||
			Number(response.headers.get('content-length')) > MAX_CONFIG_BYTES
		) {
			await response.body?.cancel();
			return BUCKETS;
		}
		if (!response.body) return BUCKETS;
		const reader = response.body.getReader();
		const chunks = [];
		let size = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > MAX_CONFIG_BYTES) {
					await reader.cancel();
					return BUCKETS;
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		const config = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
		if (!Array.isArray(config?.expiries) || config.expiries.length === 0) return BUCKETS;
		const buckets = [];
		let previousMs = 0;
		for (const name of config.expiries) {
			if (typeof name !== 'string') return BUCKETS;
			// Include the legacy exact 1y name without accepting arbitrary year durations.
			const ms = BUCKETS.find((b) => b.name === name)?.ms ?? parseDuration(name);
			if (!Number.isFinite(ms) || ms <= previousMs) return BUCKETS;
			buckets.push({ name, ms });
			previousMs = ms;
		}
		return buckets;
	} catch {
		return BUCKETS;
	}
}
