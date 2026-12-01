import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from './relative-time';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const NOW = new Date('2026-12-01T12:00:00.000Z');
const remaining = (ms: number): string => formatRelativeTime(new Date(NOW.getTime() + ms), NOW);

describe('formatRelativeTime', () => {
	// A paste is viewed a moment after it is created, so a little of its lifetime has already passed.
	it.each([
		['10 minutes', 10 * MINUTE, '10 minutes'],
		['30 minutes', 30 * MINUTE, '30 minutes'],
		['1 hour', HOUR, '1 hour'],
		['24 hours', DAY, '1 day'],
		['7 days', 7 * DAY, '7 days'],
		['30 days', 30 * DAY, '30 days']
	])('shows the full lifetime of a fresh %s paste', (_, lifetime, expected) => {
		expect(remaining(lifetime - 2 * SECOND)).toBe(expected);
	});

	it.each([
		['exactly 0', 0],
		['1 ms ago', -1],
		['1 minute ago', -MINUTE],
		['1 day ago', -DAY]
	])('says Expired when the expiry is %s', (_, ms) => {
		expect(remaining(ms)).toBe('Expired');
	});

	it.each([
		[1, '1 minute'],
		[SECOND, '1 minute'],
		[MINUTE, '1 minute'],
		[MINUTE + 1, '2 minutes'],
		[59 * MINUTE, '59 minutes'],
		[59 * MINUTE + 30 * SECOND, '1 hour'],
		[HOUR, '1 hour'],
		[HOUR + 1, '2 hours'],
		[2 * HOUR, '2 hours'],
		[23 * HOUR, '23 hours'],
		[23 * HOUR + 30 * MINUTE, '1 day'],
		[DAY, '1 day'],
		[DAY + 1, '2 days'],
		[2 * DAY, '2 days']
	])('rounds %i ms left up to %s', (ms, expected) => {
		expect(remaining(ms)).toBe(expected);
	});
});
