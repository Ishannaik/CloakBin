// What a browser gets as Content-Security-Policy: SvelteKit sets it on pages from kit.csp,
// and the handle hook must neither replace it nor leave other responses without one.
import { describe, expect, it } from 'vitest';
import config from '../svelte.config.js';
import { handle } from './hooks.server';

const KIT_POLICY = 'policy-from-sveltekit';

async function respond(
	url: string,
	init: ConstructorParameters<typeof Response>[1] = {}
): Promise<Response> {
	const request = new Request(url);
	const event = {
		url: new URL(url),
		request,
		cookies: { get: () => undefined },
		locals: {},
		getClientAddress: () => '203.0.113.7'
	};
	return handle({ event, resolve: async () => new Response('ok', init) } as never);
}

const directive = (policy: string, name: string): string =>
	policy.split(';').find((d) => d.trim().startsWith(name + ' ')) ?? '';

describe('page Content-Security-Policy (kit.csp)', () => {
	it('script-src allows no inline script and no eval', () => {
		const directives = config.kit?.csp?.directives;
		expect(directives?.['script-src']).toEqual(['self']);
		expect(config.kit?.csp?.mode).toBe('auto');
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

	it('the hook leaves the policy SvelteKit put on a page in place', async () => {
		const res = await respond('http://cloakbin.test/', {
			headers: { 'content-type': 'text/html', 'content-security-policy': KIT_POLICY }
		});
		const policy = res.headers.get('content-security-policy') ?? '';
		expect(directive(policy, 'script-src')).not.toMatch(/unsafe-(inline|eval)/);
		expect(policy).toBe(KIT_POLICY);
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
