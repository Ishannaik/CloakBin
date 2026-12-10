/**
 * Rate limit overrides from the environment. Kept free of $env so it is unit-testable;
 * hooks.server.ts passes the real environment in once, at startup.
 */
import { RATE_LIMITS } from './rateLimit';

export type RateLimitType = keyof typeof RATE_LIMITS;
export type RateLimit = { readonly requests: number; readonly windowMs: number };
export type RateLimits = Readonly<Record<RateLimitType, RateLimit>>;

/** Variable that sets each bucket's request count. Window lengths are fixed. */
export const RATE_LIMIT_ENV_VARS: Readonly<Record<RateLimitType, string>> = {
	createPaste: 'RATE_LIMIT_CREATE_PER_MIN',
	readPaste: 'RATE_LIMIT_READ_PER_MIN',
	login: 'RATE_LIMIT_LOGIN_PER_15MIN',
	default: 'RATE_LIMIT_DEFAULT_PER_MIN'
};

/** Upper bound on any override: far above real use, low enough to catch a stray extra digit. */
export const MAX_RATE_LIMIT_REQUESTS = 100_000;

const parseRequests = (name: string, raw: string | undefined, fallback: number): number => {
	const value = (raw ?? '').trim();
	if (value === '') return fallback;
	const requests = /^\d+$/.test(value) ? Number(value) : Number.NaN;
	if (requests >= 1 && requests <= MAX_RATE_LIMIT_REQUESTS) return requests;
	// Throw rather than fall back: a typo must not silently leave the built-in limit in place
	// on an instance the operator believes they reconfigured, or loosen one they meant to tighten.
	throw new Error(
		`${name} must be a whole number from 1 to ${MAX_RATE_LIMIT_REQUESTS}, got "${raw}"`
	);
};

const resolveOne = (
	type: RateLimitType,
	env: Readonly<Record<string, string | undefined>>
): RateLimit => ({
	requests: parseRequests(
		RATE_LIMIT_ENV_VARS[type],
		env[RATE_LIMIT_ENV_VARS[type]],
		RATE_LIMITS[type].requests
	),
	windowMs: RATE_LIMITS[type].windowMs
});

/**
 * The limits to enforce: RATE_LIMITS, with each request count replaced by its variable
 * when set. Unset or empty keeps the default. Throws, naming the variable, on anything
 * that is not a whole number from 1 to MAX_RATE_LIMIT_REQUESTS.
 */
export const resolveRateLimits = (
	env: Readonly<Record<string, string | undefined>>
): RateLimits => ({
	createPaste: resolveOne('createPaste', env),
	readPaste: resolveOne('readPaste', env),
	login: resolveOne('login', env),
	default: resolveOne('default', env)
});
