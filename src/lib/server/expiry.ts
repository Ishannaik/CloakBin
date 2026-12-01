/** How long a paste lives for each expiry value POST /api/paste accepts. */
export const EXPIRY_DURATIONS = {
	'10m': 10 * 60 * 1000, // 10 minutes in ms
	'30m': 30 * 60 * 1000, // 30 minutes in ms
	'1h': 60 * 60 * 1000, // 1 hour in ms
	'24h': 24 * 60 * 60 * 1000, // 24 hours in ms
	'7d': 7 * 24 * 60 * 60 * 1000, // 7 days in ms
	'30d': 30 * 24 * 60 * 60 * 1000 // 30 days in ms
} as const;

export type ExpiryOption = keyof typeof EXPIRY_DURATIONS;

/** Own keys only: `in` would also accept inherited names such as "constructor" or "__proto__". */
export const isExpiryOption = (value: unknown): value is ExpiryOption =>
	typeof value === 'string' && Object.hasOwn(EXPIRY_DURATIONS, value);

/** Every accepted expiry value, shortest duration first. */
export const EXPIRY_OPTIONS: readonly ExpiryOption[] = Object.keys(EXPIRY_DURATIONS)
	.filter(isExpiryOption)
	.sort((a, b) => EXPIRY_DURATIONS[a] - EXPIRY_DURATIONS[b]);
