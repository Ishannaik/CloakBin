import { describe, expect, it } from 'vitest';
import { MAX_RATE_LIMIT_REQUESTS, resolveRateLimits } from './rateLimitConfig';

const MINUTE = 60 * 1000;

describe('resolveRateLimits', () => {
	it('keeps the built-in limits when nothing is set', () => {
		expect(resolveRateLimits({})).toEqual({
			createPaste: { requests: 10, windowMs: MINUTE },
			readPaste: { requests: 60, windowMs: MINUTE },
			login: { requests: 10, windowMs: 15 * MINUTE },
			default: { requests: 100, windowMs: MINUTE }
		});
	});

	it('treats empty and blank values as unset, as Compose passes them', () => {
		const limits = resolveRateLimits({
			RATE_LIMIT_CREATE_PER_MIN: '',
			RATE_LIMIT_READ_PER_MIN: '  ',
			RATE_LIMIT_LOGIN_PER_15MIN: '',
			RATE_LIMIT_DEFAULT_PER_MIN: undefined
		});
		expect(limits).toEqual(resolveRateLimits({}));
	});

	it('raises the create limit from RATE_LIMIT_CREATE_PER_MIN', () => {
		const limits = resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: '60' });
		expect(limits.createPaste).toEqual({ requests: 60, windowMs: MINUTE });
		expect(limits.readPaste.requests).toBe(60);
		expect(limits.login.requests).toBe(10);
		expect(limits.default.requests).toBe(100);
	});

	it('sets the read limit from RATE_LIMIT_READ_PER_MIN', () => {
		const limits = resolveRateLimits({ RATE_LIMIT_READ_PER_MIN: '600' });
		expect(limits.readPaste).toEqual({ requests: 600, windowMs: MINUTE });
		expect(limits.createPaste.requests).toBe(10);
	});

	it('sets the default limit from RATE_LIMIT_DEFAULT_PER_MIN', () => {
		const limits = resolveRateLimits({ RATE_LIMIT_DEFAULT_PER_MIN: '1000' });
		expect(limits.default).toEqual({ requests: 1000, windowMs: MINUTE });
		expect(limits.createPaste.requests).toBe(10);
	});

	it('sets the login limit on its own, keeping its 15-minute window', () => {
		const limits = resolveRateLimits({ RATE_LIMIT_LOGIN_PER_15MIN: '5' });
		expect(limits.login).toEqual({ requests: 5, windowMs: 15 * MINUTE });
		expect(limits.createPaste.requests).toBe(10);
		expect(limits.readPaste.requests).toBe(60);
		expect(limits.default.requests).toBe(100);
	});

	it('leaves the login limit alone when the others are raised', () => {
		const limits = resolveRateLimits({
			RATE_LIMIT_CREATE_PER_MIN: '1000',
			RATE_LIMIT_READ_PER_MIN: '1000',
			RATE_LIMIT_DEFAULT_PER_MIN: '1000'
		});
		expect(limits.login.requests).toBe(10);
	});

	it('accepts the bounds and surrounding whitespace', () => {
		expect(resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: '1' }).createPaste.requests).toBe(1);
		expect(
			resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: String(MAX_RATE_LIMIT_REQUESTS) }).createPaste
				.requests
		).toBe(100000);
		expect(resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: ' 25 ' }).createPaste.requests).toBe(25);
	});

	it.each([
		['zero', '0'],
		['negative', '-5'],
		['decimal', '1.5'],
		['exponent', '1e3'],
		['explicit plus sign', '+5'],
		['hex', '0x10'],
		['garbage', 'lots'],
		['number with a unit', '60/min'],
		['above the maximum', '100001'],
		['far above the maximum', '99999999999999999999'],
		['infinity', 'Infinity'],
		['NaN', 'NaN']
	])('throws on a %s value instead of falling back', (_label, raw) => {
		expect(() => resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: raw })).toThrow(
			/RATE_LIMIT_CREATE_PER_MIN/
		);
	});

	it('names the variable that is wrong', () => {
		expect(() => resolveRateLimits({ RATE_LIMIT_READ_PER_MIN: '0' })).toThrow(
			/RATE_LIMIT_READ_PER_MIN/
		);
		expect(() => resolveRateLimits({ RATE_LIMIT_LOGIN_PER_15MIN: 'abc' })).toThrow(
			/RATE_LIMIT_LOGIN_PER_15MIN/
		);
		expect(() => resolveRateLimits({ RATE_LIMIT_DEFAULT_PER_MIN: '-1' })).toThrow(
			/RATE_LIMIT_DEFAULT_PER_MIN/
		);
	});

	it('quotes the bad value and the allowed range in the error', () => {
		expect(() => resolveRateLimits({ RATE_LIMIT_CREATE_PER_MIN: '0' })).toThrow(
			'RATE_LIMIT_CREATE_PER_MIN must be a whole number from 1 to 100000, got "0"'
		);
	});
});
