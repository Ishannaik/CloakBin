// What a browser gets as Content-Security-Policy: SvelteKit sets it on pages from kit.csp,
// and the handle hook must neither replace it nor leave other responses without one.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { Cookies, RequestEvent } from '@sveltejs/kit';
import config from '../svelte.config.js';
import { handle } from './hooks.server';

const noop = (): void => {};

const cookies: Cookies = {
	get: () => undefined,
	getAll: () => [],
	set: noop,
	delete: noop,
	serialize: () => ''
};

const requestEvent = (url: string): RequestEvent => ({
	cookies,
	fetch,
	getClientAddress: () => '203.0.113.7',
	locals: { isAdmin: false, user: null },
	params: {},
	platform: undefined,
	request: new Request(url),
	route: { id: null },
	setHeaders: noop,
	url: new URL(url),
	isDataRequest: false,
	isSubRequest: false,
	isRemoteRequest: false,
	// SvelteKit takes Span from @opentelemetry/api, an optional peer that is not installed;
	// tracing is off and the hook never reads it.
	tracing: { enabled: false, root: {}, current: {} }
});

const respond = (
	url: string,
	init: ConstructorParameters<typeof Response>[1] = {}
): Promise<Response> =>
	Promise.resolve(
		handle({ event: requestEvent(url), resolve: async () => new Response('ok', init) })
	);

const directive = (policy: string, name: string): string =>
	policy.split(';').find((d) => d.trim().startsWith(name + ' ')) ?? '';

// The shape SvelteKit sends in hash mode: the directives from kit.csp plus the sha256 of the
// inline bootstrap script it rendered.
const bootstrapHash = createHash('sha256').update('__sveltekit_bootstrap').digest('base64');
const KIT_POLICY = `default-src 'self'; script-src 'self' 'sha256-${bootstrapHash}'; frame-ancestors 'none'`;

describe('page Content-Security-Policy (kit.csp)', () => {
	it('script-src is self plus the hashes SvelteKit adds: no nonce, inline or eval', () => {
		expect(config.kit?.csp?.mode).toBe('hash');
		expect(config.kit?.csp?.directives?.['script-src']).toEqual(['self']);
	});

	it('keeps the other directives as strict as before', () => {
		expect(config.kit?.csp?.directives).toMatchObject({
			'default-src': ['self'],
			'img-src': ['self', 'data:', 'blob:'],
			'font-src': ['self', 'data:'],
			'connect-src': ['self'],
			'frame-ancestors': ['none'],
			'base-uri': ['self'],
			'form-action': ['self']
		});
	});

	it("the hook leaves SvelteKit's hash-based policy on a page in place", async () => {
		const res = await respond('http://cloakbin.test/', {
			headers: { 'content-type': 'text/html', 'content-security-policy': KIT_POLICY }
		});
		const scriptSrc = directive(res.headers.get('content-security-policy') ?? '', 'script-src');
		expect(scriptSrc).not.toMatch(/unsafe-(inline|eval)/);
		expect(scriptSrc).not.toContain('nonce-');
		expect(scriptSrc).toMatch(/'sha256-[A-Za-z0-9+/]+=*'/);
		expect(res.headers.get('content-security-policy')).toBe(KIT_POLICY);
	});
});

describe('responses SvelteKit sets no policy on (API, redirects)', () => {
	it('get one that allows no script at all', async () => {
		const res = await respond('http://cloakbin.test/api/paste/abc', {
			headers: { 'content-type': 'application/json' }
		});
		const policy = res.headers.get('content-security-policy') ?? '';
		expect(directive(policy, 'default-src')).toBe("default-src 'none'");
		expect(policy).toContain("frame-ancestors 'none'");
		expect(policy).not.toMatch(/unsafe-/);
	});

	it('still get the other security headers', async () => {
		const res = await respond('http://cloakbin.test/api/paste/abc');
		expect(res.headers.get('x-frame-options')).toBe('DENY');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
		expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');
	});
});
