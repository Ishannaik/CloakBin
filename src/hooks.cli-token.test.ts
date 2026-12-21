// The CLI token in the server hook: it signs in a member on the CLI routes only, an unknown
// token is refused, and a token never carries admin rights.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'crypto';
import { handle } from './hooks.server';
import { accounts } from '$lib/db/accounts';
import { hashToken, SESSION_COOKIE } from '$lib/server/accounts/service';
import { signAdminSession } from '$lib/server/admin-auth';

const ADMIN_USER = 'admin';
const ADMIN_PASS = 'admin-password-for-tests';
const token = randomBytes(32).toString('base64url');
const unknownToken = randomBytes(32).toString('base64url');
let memberId = '';

beforeAll(async () => {
	vi.stubEnv('ADMIN_USER', ADMIN_USER);
	vi.stubEnv('ADMIN_PASS', ADMIN_PASS);
	const user = await accounts.createUser({ username: 'cli-member', passwordHash: 'x' });
	if (!user.success) throw new Error(user.error);
	memberId = user.data.id;
	await accounts.createSession({
		tokenHash: hashToken(token),
		userId: memberId,
		expiresAt: new Date(Date.now() + 3600_000)
	});
});

afterAll(() => {
	vi.unstubAllEnvs();
});

type Seen = { isAdmin: boolean; user: { id: string } | null } | null;

/** Run the hook; returns the response and the locals the route would have seen. */
async function run(
	method: string,
	path: string,
	{ bearer, cookies = {} }: { bearer?: string; cookies?: Record<string, string> }
) {
	const request = new Request(`http://localhost${path}`, {
		method,
		headers: bearer ? { Authorization: `Bearer ${bearer}` } : {}
	});
	const locals: { isAdmin: boolean; user: { id: string } | null } = { isAdmin: false, user: null };
	let seen: Seen = null;
	const event = {
		request,
		url: new URL(request.url),
		locals,
		cookies: { get: (name: string) => cookies[name] },
		getClientAddress: () => `10.0.0.${Math.floor(Math.random() * 250)}`
	};
	const response = await handle({
		event: event as unknown as Parameters<typeof handle>[0]['event'],
		resolve: async () => {
			seen = { isAdmin: locals.isAdmin, user: locals.user };
			return new Response('ok');
		}
	});
	return { response, seen: seen as Seen };
}

describe('CLI token in the server hook', () => {
	it('signs in the member on a CLI route', async () => {
		const { response, seen } = await run('GET', '/api/cli/pastes', { bearer: token });
		expect(response.status).toBe(200);
		expect(seen?.user?.id).toBe(memberId);
	});

	it('never grants admin, even with a valid admin cookie', async () => {
		const admin = signAdminSession(ADMIN_USER, ADMIN_PASS);
		const { seen } = await run('DELETE', '/api/paste/abc12345', {
			bearer: token,
			cookies: { admin_session: admin }
		});
		expect(seen?.isAdmin).toBe(false);
		expect(seen?.user?.id).toBe(memberId);

		// The same admin cookie without a token still works, so the test above is meaningful.
		const plain = await run('GET', '/admin', { cookies: { admin_session: admin } });
		expect(plain.seen?.isAdmin).toBe(true);
	});

	it('refuses an unknown token with 401 instead of serving the request anonymously', async () => {
		const { response, seen } = await run('DELETE', '/api/paste/abc12345', {
			bearer: unknownToken
		});
		expect(response.status).toBe(401);
		expect(seen).toBeNull();
	});

	it('answers 503, not 401, when the account store fails during the lookup', async () => {
		const spy = vi
			.spyOn(accounts, 'getSession')
			.mockResolvedValueOnce({ success: false, error: 'store down' });
		try {
			const { response, seen } = await run('GET', '/api/cli/pastes', { bearer: token });
			expect(response.status).toBe(503);
			expect(seen).toBeNull();
		} finally {
			spy.mockRestore();
		}
	});

	it('ignores the token on other routes', async () => {
		const { seen } = await run('GET', '/admin/users', { bearer: token });
		expect(seen?.user).toBeNull();
		expect(seen?.isAdmin).toBe(false);
	});

	it('still accepts the session cookie when no token is sent', async () => {
		const { seen } = await run('GET', '/api/cli/pastes', { cookies: { [SESSION_COOKIE]: token } });
		expect(seen?.user?.id).toBe(memberId);
	});
});
