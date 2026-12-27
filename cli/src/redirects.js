const MAX_REDIRECTS = 5;

/**
 * fetch that lets the caller decide about every redirect, which fetch itself cannot do.
 * @param {string} url
 * @param {RequestInit & { headers: Record<string, string> }} init
 * @param {object} rules
 * @param {(origin: string) => void} [rules.check] throws when a redirect may not go there
 * @param {(origin: string) => Record<string, string>} [rules.headersFor] extra headers per origin.
 * They describe the first request, so a POST that a redirect turned into a GET goes without them.
 * @returns {Promise<Response>}
 */
export async function fetchWithRules(url, init, { check, headersFor }) {
	let target = new URL(url);
	let { method, body } = init;
	for (let redirects = 0; ; redirects++) {
		const res = await fetch(target, {
			...init,
			method,
			body,
			headers: { ...init.headers, ...(method === init.method && headersFor?.(target.origin)) },
			redirect: 'manual'
		});
		const location = res.headers.get('location');
		if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
		await res.body?.cancel();
		if (redirects === MAX_REDIRECTS) throw new Error('too many redirects');
		target = new URL(location, target);
		check?.(target.origin);
		// The same rule as fetch: only 307 and 308 send a POST again.
		if (method === 'POST' && res.status < 307) {
			method = 'GET';
			body = undefined;
		}
	}
}
