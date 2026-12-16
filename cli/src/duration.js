const MS = {
	w: 7 * 24 * 60 * 60 * 1000,
	d: 24 * 60 * 60 * 1000,
	h: 60 * 60 * 1000,
	m: 60 * 1000
};

/**
 * Built-in fallback expiry buckets for older or unreachable servers (including legacy 1y).
 * At runtime the CLI discovers the server's canonical buckets from `GET /api/config`
 * (defined in `src/lib/expiry.ts` in the web app).
 */
const BUCKETS = [
	{ name: '1h', ms: 3_600_000 },
	{ name: '24h', ms: 86_400_000 },
	{ name: '7d', ms: 604_800_000 },
	{ name: '30d', ms: 2_592_000_000 },
	{ name: '1y', ms: 31_536_000_000 }
];

/**
 * Parse a human duration like `2h30m`, `1w2d`, `45m`.
 * Units w/d/h/m, each at most once, any order, case-insensitive.
 * @param {string} str
 * @returns {number|null} total milliseconds > 0, or null
 */
export function parseDuration(str) {
	if (str == null || typeof str !== 'string' || str === '') return null;

	// whole-string: one or more (\d+[wdhm]), each unit at most once
	if (!/^(\d+[wdhm])+$/i.test(str)) return null;

	const re = /(\d+)([wdhm])/gi;
	const seen = new Set();
	let total = 0;
	let m;
	while ((m = re.exec(str)) !== null) {
		const unit = m[2].toLowerCase();
		if (seen.has(unit)) return null; // unit repeated
		seen.add(unit);
		const n = Number(m[1]);
		if (!Number.isFinite(n) || n < 0) return null;
		total += n * MS[unit];
	}

	if (!Number.isFinite(total) || total <= 0) return null;
	return total;
}

/**
 * Resolve expiry string to a configured bucket, falling back to built-in buckets.
 * @param {string} str
 * @param {{name: string, ms: number}[]} [buckets] Nonempty, shortest first.
 * @returns {{ bucket: string, requestedMs: number, snapped: boolean, capped: boolean } | null}
 */
export function resolveExpiry(str, buckets = BUCKETS) {
	if (str == null || typeof str !== 'string' || str === '') return null;

	// Legacy 1y is an exact bucket name, not a general-purpose duration unit.
	const requestedMs = BUCKETS.find((b) => b.name === str)?.ms ?? parseDuration(str);
	if (requestedMs == null) return null;

	const max = buckets[buckets.length - 1];
	if (requestedMs > max.ms) {
		return {
			bucket: max.name,
			requestedMs,
			snapped: true,
			capped: true
		};
	}

	const bucket = buckets.find((b) => b.ms >= requestedMs);
	// always found since requestedMs <= max.ms
	return {
		bucket: bucket.name,
		requestedMs,
		snapped: bucket.ms !== requestedMs,
		capped: false
	};
}

export { BUCKETS };
