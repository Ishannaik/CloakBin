import { describe, it, expect } from 'vitest';
import { decodeCursor, encodeCursor, parseListLimit } from './cli-pastes';

describe('parseListLimit', () => {
	it('defaults to 50 and clamps to 1..100', () => {
		expect(parseListLimit(null)).toBe(50);
		expect(parseListLimit('')).toBe(50);
		expect(parseListLimit('10')).toBe(10);
		expect(parseListLimit('0')).toBe(1);
		expect(parseListLimit('100')).toBe(100);
		expect(parseListLimit('5000')).toBe(100);
	});

	it('rejects values that are not whole numbers', () => {
		for (const raw of ['-1', '1.5', 'ten', '1e3', ' 5'])
			expect(parseListLimit(raw), raw).toBeNull();
	});
});

describe('page cursor', () => {
	it('round-trips', () => {
		const cursor = { createdAt: new Date('2026-12-01T10:00:00.123Z'), id: 'AbC_12-x' };
		const raw = encodeCursor(cursor);
		expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(decodeCursor(raw)).toEqual(cursor);
	});

	it('is null when absent', () => {
		expect(decodeCursor(null)).toBeNull();
		expect(decodeCursor('')).toBeNull();
	});

	it('rejects cursors it did not make', () => {
		const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
		for (const raw of [
			'not base64!',
			enc('a string'),
			enc({ t: 'soon', i: 'abc' }),
			enc({ t: 1, i: '../etc' }),
			enc({ t: 1, i: { $gt: '' } }),
			enc({ t: -5, i: 'abc' }),
			enc({ t: 8_640_000_000_000_001, i: 'abc' }),
			'x'.repeat(201)
		]) {
			expect(decodeCursor(raw), raw).toBe('invalid');
		}
	});

	it('accepts the last valid Date', () => {
		const raw = Buffer.from(JSON.stringify({ t: 8_640_000_000_000_000, i: 'abc' })).toString(
			'base64url'
		);
		expect(decodeCursor(raw)).toEqual({ createdAt: new Date(8_640_000_000_000_000), id: 'abc' });
	});
});
