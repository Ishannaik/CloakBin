/**
 * A local paste server for CLI tests. It stores what it is sent, burns on POST /burn after
 * checking the access proof, and has no /api/config, so the CLI uses its built-in expiries.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

export async function startFakeServer({ sendExpiresAt = true } = {}) {
	const pastes = new Map();
	const stats = { burns: 0, gets: 0, requests: 0 };
	/** Set to `(method, url) => location` to answer some requests with a 307. */
	const hooks = { redirect: null };
	const server = createServer((req, res) => {
		stats.requests++;
		const location = hooks.redirect?.(req.method, req.url);
		if (location) {
			res.writeHead(307, { Location: location });
			return res.end();
		}
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			const send = (status, data) => {
				res.writeHead(status, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(data));
			};
			if (req.url === '/api/config') return send(404, { error: 'Not found' });
			if (req.method === 'POST' && req.url === '/api/paste') {
				const id = `id${pastes.size + 1}`;
				const p = JSON.parse(body);
				pastes.set(id, {
					content: p.content,
					salt: p.salt ?? null,
					burn: !!p.burnAfterRead,
					authHash: p.authHash ?? null,
					expiry: p.expiry,
					language: p.language ?? null
				});
				return send(201, sendExpiresAt ? { id, expiresAt: '2030-01-01T00:00:00.000Z' } : { id });
			}
			const [, , , id, action] = req.url.split('?')[0].split('/');
			const paste = pastes.get(id);
			if (!paste) return send(404, { error: 'Not found' });
			if (req.method === 'POST' && action === 'burn') {
				const { access } = JSON.parse(body || '{}');
				const hash = createHash('sha256')
					.update(Buffer.from(access ?? '', 'base64url'))
					.digest('hex');
				if (paste.authHash && hash !== paste.authHash) return send(401, {});
				stats.burns++;
				pastes.delete(id);
				return send(200, { content: paste.content, salt: paste.salt });
			}
			stats.gets++;
			send(200, {
				content: paste.burn ? null : paste.content,
				salt: paste.salt,
				hasPassword: !!paste.salt,
				burnAfterRead: paste.burn
			});
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const host = `http://127.0.0.1:${server.address().port}`;
	return {
		host,
		pastes,
		stats,
		hooks,
		/** Store an already-encrypted paste under a fixed id and return its link. */
		add(id, enc, { burn = false, authHash = null } = {}) {
			pastes.set(id, { content: enc.contentBase64, salt: enc.saltBase64 ?? null, burn, authHash });
			return `${host}/p/${id}${enc.keyBase64url ? `#${enc.keyBase64url}` : ''}`;
		},
		async close() {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	};
}
