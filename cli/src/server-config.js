import { BUCKETS, parseDuration } from './duration.js';

/** Discover public expiry buckets; older or unavailable servers use built-in defaults. */
export async function discoverExpiryBuckets(host, ua) {
	try {
		const response = await fetch(`${host}/api/config`, {
			headers: { 'User-Agent': ua },
			signal: AbortSignal.timeout(5000),
			redirect: 'error',
			credentials: 'omit'
		});
		if (response.status !== 200) {
			await response.body?.cancel();
			return BUCKETS;
		}
		const config = await response.json();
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
