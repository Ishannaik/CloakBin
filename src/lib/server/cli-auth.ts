/**
 * Member tokens sent by the CLI as `Authorization: Bearer <token>`.
 *
 * The token is a member session token, the same kind the `cb_session` cookie holds, so it
 * resolves through the account store like the cookie does.
 *
 * SECURITY: the header is honoured ONLY on the routes the CLI needs (create, read, burn,
 * delete own paste, list own pastes). Every other route ignores it. A token never grants
 * admin rights: the admin session is a separate signed cookie, and a request that sends a
 * token is treated as a plain member even if it also carries the admin cookie.
 * The store lookup is passed in, so this module has no $env/$lib imports and is unit-testable.
 */
import type { SessionUser } from './accounts/service';

const PASTE_ID = /^\/api\/paste\/[^/]+$/;
const PASTE_BURN = /^\/api\/paste\/[^/]+\/burn$/;
export const CLI_PASTES_PATH = '/api/cli/pastes';

/** True for the method and path pairs a CLI token may be used on. */
export function isCliTokenRoute(method: string, path: string): boolean {
	if (method === 'POST' && path === '/api/paste') return true;
	if (method === 'GET' && PASTE_ID.test(path)) return true;
	if (method === 'POST' && PASTE_BURN.test(path)) return true;
	// SECURITY: delete is owner-only in the route itself; the token never makes anyone admin.
	if (method === 'DELETE' && PASTE_ID.test(path)) return true;
	if (method === 'GET' && path === CLI_PASTES_PATH) return true;
	return false;
}

const BEARER = /^Bearer\s+(\S+)$/i;

/** The token in the Authorization header, or null when there is no Bearer header. */
export function bearerToken(request: Request): string | null {
	const header = request.headers.get('authorization');
	if (!header) return null;
	const match = BEARER.exec(header.trim());
	return match ? match[1] : null;
}

/**
 * - none: no Bearer header, or a route that ignores it; fall back to the cookie session
 * - user: a valid token; the request runs as this member and never as admin
 * - invalid: a Bearer header that matches no live session; answer 401, do not go anonymous
 * - unavailable: the account store could not answer; answer 503 so the CLI does not tell a
 *   signed-in user to log in again
 */
export type CliAuth =
	| { kind: 'none' }
	| { kind: 'user'; user: SessionUser }
	| { kind: 'invalid' }
	| { kind: 'unavailable' };

export async function resolveCliAuth(
	request: Request,
	path: string,
	lookup: (token: string) => Promise<SessionUser | null | 'unavailable'>
): Promise<CliAuth> {
	if (!isCliTokenRoute(request.method, path)) return { kind: 'none' };
	const token = bearerToken(request);
	if (token === null) return { kind: 'none' };
	const user = await lookup(token);
	if (user === 'unavailable') return { kind: 'unavailable' };
	return user ? { kind: 'user', user } : { kind: 'invalid' };
}
