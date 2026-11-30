import adapterAuto from '@sveltejs/adapter-auto';
import adapterNode from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// SVELTEKIT_ADAPTER=node builds a standalone Node server (used by the Dockerfile).
// Anything else keeps adapter-auto, which detects Vercel, Netlify and similar hosts.
const adapter =
	process.env.SVELTEKIT_ADAPTER === 'node' ? adapterNode({ out: 'build' }) : adapterAuto();

/** @type {import('@sveltejs/kit').Config} */
const config = {
	// Consult https://svelte.dev/docs/kit/integrations
	// for more information about preprocessors
	preprocess: vitePreprocess(),

	kit: {
		adapter,
		// SECURITY: the decryption key lives in the URL fragment, so any script that runs on a
		// page can read it. SvelteKit adds the sha256 hash of its own inline bootstrap script to
		// script-src, so it needs neither 'unsafe-inline' nor 'unsafe-eval'. Hashes, not nonces:
		// the home page is publicly cacheable, and a cached nonce is the same for every visitor.
		// Hash mode cannot cover data streamed from load functions; no load function streams.
		// style-src keeps 'unsafe-inline': Svelte transitions (fade, slide) inject <style>
		// elements at runtime and components render style="" attributes.
		csp: {
			mode: 'hash',
			directives: {
				'default-src': ['self'],
				'script-src': ['self'],
				'style-src': ['self', 'unsafe-inline'],
				'img-src': ['self', 'data:', 'blob:'],
				'font-src': ['self', 'data:'],
				'connect-src': ['self'],
				'frame-ancestors': ['none'],
				'base-uri': ['self'],
				'form-action': ['self']
			}
		}
	}
};

export default config;
