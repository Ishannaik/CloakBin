import { describe, it, expect, vi } from 'vitest';
import { bearerToken, isCliTokenRoute, resolveCliAuth } from './cli-auth';

const member = { id: 'u1', username: 'alice' };

function request(method: string, path: string, auth?: string) {
	return new Request(`http://localhost${path}`, {
		method,
		headers: auth ? { Authorization: auth } : {}
	});
}

describe('isCliTokenRoute', () => {
	it('allows only the routes the CLI uses', () => {
		expect(isCliTokenRoute('POST', '/api/paste')).toBe(true);
		expect(isCliTokenRoute('GET', '/api/paste/abc123')).toBe(true);
		expect(isCliTokenRoute('POST', '/api/paste/abc123/burn')).toBe(true);
		expect(isCliTokenRoute('DELETE', '/api/paste/abc123')).toBe(true);
		expect(isCliTokenRoute('GET', '/api/cli/pastes')).toBe(true);
	});

	it('ignores the token everywhere else, including admin pages', () => {
		for (const [method, path] of [
			['GET', '/admin'],
			['POST', '/admin/pastes'],
			['POST', '/admin/users'],
			['POST', '/admin/settings'],
			['DELETE', '/api/paste'],
			['DELETE', '/api/paste/abc123/burn'],
			['DELETE', '/api/paste/abc/def'],
			['POST', '/api/cli/pastes'],
			['GET', '/api/cli/pastes/extra'],
			['POST', '/login']
		]) {
			expect(isCliTokenRoute(method, path), `${method} ${path}`).toBe(false);
		}
	});
});

describe('bearerToken', () => {
	it('reads a Bearer header and nothing else', () => {
		expect(bearerToken(request('GET', '/', 'Bearer abc'))).toBe('abc');
		expect(bearerToken(request('GET', '/', 'bearer abc'))).toBe('abc');
		expect(bearerToken(request('GET', '/', 'Basic dXNlcjpwYXNz'))).toBeNull();
		expect(bearerToken(request('GET', '/'))).toBeNull();
	});
});

describe('resolveCliAuth', () => {
	it('is none without a Bearer header, and does not look anything up', async () => {
		const lookup = vi.fn();
		expect(
			await resolveCliAuth(request('GET', '/api/cli/pastes'), '/api/cli/pastes', lookup)
		).toEqual({ kind: 'none' });
		expect(lookup).not.toHaveBeenCalled();
	});

	it('is none on a route that ignores the token, even with a valid one', async () => {
		const lookup = vi.fn().mockResolvedValue(member);
		const req = request('POST', '/admin/users', 'Bearer good');
		expect(await resolveCliAuth(req, '/admin/users', lookup)).toEqual({ kind: 'none' });
		expect(lookup).not.toHaveBeenCalled();
	});

	it('signs in the member for a valid token', async () => {
		const lookup = vi.fn().mockResolvedValue(member);
		const req = request('DELETE', '/api/paste/abc', 'Bearer good');
		expect(await resolveCliAuth(req, '/api/paste/abc', lookup)).toEqual({
			kind: 'user',
			user: member
		});
		expect(lookup).toHaveBeenCalledWith('good');
	});

	it('is invalid for an unknown or ended token, so the request is refused', async () => {
		const lookup = vi.fn().mockResolvedValue(null);
		const req = request('GET', '/api/cli/pastes', 'Bearer ended');
		expect(await resolveCliAuth(req, '/api/cli/pastes', lookup)).toEqual({ kind: 'invalid' });
	});

	it('is unavailable when the account store cannot answer, not invalid', async () => {
		const lookup = vi.fn().mockResolvedValue('unavailable');
		const req = request('GET', '/api/cli/pastes', 'Bearer good');
		expect(await resolveCliAuth(req, '/api/cli/pastes', lookup)).toEqual({ kind: 'unavailable' });
	});
});
