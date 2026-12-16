/**
 * Canonical list of paste expiry buckets, shortest duration first.
 * Shared between the client UI and server API (`POST /api/paste`, `GET /api/config`).
 */
export const EXPIRY_BUCKETS = [
	{ value: '10m', label: '10 Minutes', ms: 10 * 60 * 1000 },
	{ value: '30m', label: '30 Minutes', ms: 30 * 60 * 1000 },
	{ value: '1h', label: '1 Hour', ms: 60 * 60 * 1000 },
	{ value: '24h', label: '24 Hours', ms: 24 * 60 * 60 * 1000 },
	{ value: '7d', label: '7 Days', ms: 7 * 24 * 60 * 60 * 1000 },
	{ value: '30d', label: '30 Days', ms: 30 * 24 * 60 * 60 * 1000 }
] as const;

export type ExpiryOption = (typeof EXPIRY_BUCKETS)[number]['value'];

/** Duration in milliseconds for each expiry value `POST /api/paste` accepts. */
export const EXPIRY_DURATIONS: Record<ExpiryOption, number> = Object.fromEntries(
	EXPIRY_BUCKETS.map((bucket) => [bucket.value, bucket.ms])
) as Record<ExpiryOption, number>;

/** Own keys only: `in` would also accept inherited names such as "constructor" or "__proto__". */
export const isExpiryOption = (value: unknown): value is ExpiryOption =>
	typeof value === 'string' && Object.hasOwn(EXPIRY_DURATIONS, value);

/** Every accepted expiry value, shortest duration first. */
export const EXPIRY_OPTIONS: readonly ExpiryOption[] = EXPIRY_BUCKETS.map((bucket) => bucket.value);

/** Options array for `ExpirySelect`. */
export const EXPIRY_SELECT_OPTIONS: readonly { value: ExpiryOption; label: string }[] =
	EXPIRY_BUCKETS.map(({ value, label }) => ({ value, label }));
