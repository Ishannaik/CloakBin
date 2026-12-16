import { describe, expect, it } from 'vitest';
import {
	EXPIRY_BUCKETS,
	EXPIRY_DURATIONS,
	EXPIRY_OPTIONS,
	EXPIRY_SELECT_OPTIONS,
	isExpiryOption
} from './expiry';

describe('expiry buckets', () => {
	it('orders EXPIRY_BUCKETS strictly shortest duration first', () => {
		for (let i = 1; i < EXPIRY_BUCKETS.length; i++) {
			expect(EXPIRY_BUCKETS[i].ms).toBeGreaterThan(EXPIRY_BUCKETS[i - 1].ms);
		}
	});

	it('derives EXPIRY_OPTIONS, EXPIRY_DURATIONS, and EXPIRY_SELECT_OPTIONS from EXPIRY_BUCKETS', () => {
		expect(EXPIRY_OPTIONS).toEqual(EXPIRY_BUCKETS.map((b) => b.value));
		expect(EXPIRY_SELECT_OPTIONS).toEqual(
			EXPIRY_BUCKETS.map(({ value, label }) => ({ value, label }))
		);
		for (const bucket of EXPIRY_BUCKETS) {
			expect(EXPIRY_DURATIONS[bucket.value]).toBe(bucket.ms);
		}
	});

	it('validates only own expiry bucket keys in isExpiryOption', () => {
		for (const option of EXPIRY_OPTIONS) {
			expect(isExpiryOption(option)).toBe(true);
		}
		expect(isExpiryOption('constructor')).toBe(false);
		expect(isExpiryOption('__proto__')).toBe(false);
		expect(isExpiryOption('toString')).toBe(false);
		expect(isExpiryOption('1y')).toBe(false);
		expect(isExpiryOption('')).toBe(false);
		expect(isExpiryOption(3600)).toBe(false);
		expect(isExpiryOption(null)).toBe(false);
	});
});
