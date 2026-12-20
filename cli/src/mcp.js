/**
 * cloakbin mcp: an MCP server over stdio. Encryption and decryption run in this process, so
 * the paste server still sees only ciphertext. No tool runs commands or touches files.
 * SECURITY: stdout carries the protocol. Nothing else may write to it.
 */
import { validateHost } from './host.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export const MCP_USAGE = `Usage: cloakbin mcp [--host <url>] [--anon]

Runs an MCP server on stdin/stdout with the tools create_paste, create_secret_link and
read_paste. Content is encrypted and decrypted on this machine. Needs Node.js 20 or newer.

  --host <url>   Server for new pastes: flag > CLOAKBIN_HOST > config host > https://cloakbin.com
  --anon         Do not use your login
  -h, --help     Show this help
`;

/** @param {string[]} args the arguments after `mcp` */
export function parseArgs(args) {
	const flags = { host: undefined, anon: false, help: false };
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--host' || arg.startsWith('--host=')) {
			const value = arg === '--host' ? args[++i] : arg.slice('--host='.length);
			if (value === undefined) throw new Error('--host requires a value');
			flags.host = validateHost(value);
		} else if (arg === '--anon') flags.anon = true;
		else if (arg === '-h' || arg === '--help') flags.help = true;
		else throw new Error(`unknown mcp argument ${arg}`);
	}
	return flags;
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

/** Tool failures go back to the client as results, never as text on stdout. */
const guard = (handler) => async (args) => {
	try {
		return await handler(args);
	} catch (err) {
		return { ...text(`Error: ${err.message}`), isError: true };
	}
};

/**
 * @param {{ host: string, anon: boolean, help: boolean }} flags
 * @param {{ config: { burn?: boolean, expiry?: string }, createPaste: Function, fetchPlaintext: Function, VERSION: string }} deps
 * @returns {Promise<number>}
 */
export async function main(flags, { config, createPaste, fetchPlaintext, VERSION }) {
	if (flags.help) {
		process.stdout.write(MCP_USAGE);
		return 0;
	}
	if (Number(process.versions.node.split('.')[0]) < 20) {
		throw new Error(`cloakbin mcp needs Node.js 20 or newer (this is ${process.version})`);
	}
	// WHY dynamic: the SDK needs Node 20, and the other commands still run on Node 18.
	const { McpServer } = await import('@modelcontextprotocol/server');
	const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
	const z = await import('zod/v4');

	const create = async ({ content, language, expiry, burn, password }) => {
		const receipt = await createPaste(Buffer.from(content, 'utf8'), {
			host: flags.host,
			anon: flags.anon,
			expiry,
			burn,
			password: password ?? null,
			lang: language ?? null,
			json: true // keeps createPaste quiet
		});
		const when = receipt.expiresAt ? `Expires: ${receipt.expiresAt}\n` : '';
		const burns = receipt.burn ? 'Deleted after the first read.\n' : '';
		const pw = password ? 'The reader also needs the password.\n' : '';
		return text(`${receipt.url}\n${when}${burns}${pw}`.trimEnd());
	};

	const content = z.string().min(1).describe('Text to encrypt');
	const password = z
		.string()
		.min(1)
		.optional()
		.describe('Optional password. The link then has no key, and readers need the password');
	const expiry = z
		.string()
		.optional()
		.describe('Lifetime, e.g. 1h, 24h, 7d, 30d. Rounded up to what the server allows');

	const createServer = () => {
		const server = new McpServer({ name: 'cloakbin', version: VERSION });
		server.registerTool(
			'create_paste',
			{
				description:
					'Encrypt text on this machine and upload only the ciphertext to CloakBin. Returns a share link. The link contains the decryption key, so treat it as private.',
				inputSchema: z.object({
					content,
					language: z
						.string()
						.regex(/^[a-zA-Z0-9_-]{1,30}$/)
						.optional()
						.describe('Syntax highlighting language, e.g. python'),
					expiry,
					burn: z.boolean().optional().describe('Delete the paste after its first read'),
					password
				})
			},
			guard((args) =>
				create({
					...args,
					expiry: args.expiry ?? config.expiry ?? '7d',
					burn: args.burn ?? config.burn ?? false
				})
			)
		);
		server.registerTool(
			'create_secret_link',
			{
				description:
					'Share a secret (password, token, key) as a one-time link. It is encrypted on this machine, deleted after the first read, and expires in 1h by default. Give the user the link. Do not repeat the secret itself in your reply.',
				inputSchema: z.object({ content, expiry, password })
			},
			guard((args) => create({ ...args, expiry: args.expiry ?? '1h', burn: true }))
		);
		server.registerTool(
			'read_paste',
			{
				description:
					'Fetch a CloakBin link and decrypt it on this machine. Returns the text. A burn-after-read paste is deleted by the read, so it is only read when burn is true. Binary pastes are refused, but a burn paste is already deleted by then.',
				inputSchema: z.object({
					link: z.string().min(1).describe('The full CloakBin link, including the #key part'),
					password: z
						.string()
						.min(1)
						.optional()
						.describe('Password, for password-protected pastes'),
					burn: z
						.boolean()
						.optional()
						.describe('Set true to read a burn-after-read paste, which deletes it')
				})
			},
			guard(async ({ link, password, burn }) => {
				const bytes = await fetchPlaintext(link, {
					host: flags.host,
					anon: flags.anon,
					password: password ?? null,
					burn: burn === true,
					save: null
				}).catch((err) => {
					// The shared errors name CLI flags; name this tool's arguments instead.
					throw new Error(
						err.message
							.replace('Re-run with --burn to read it.', 'Call again with burn: true to read it.')
							.replace('provide --password', 'pass password')
					);
				});
				try {
					return text(utf8.decode(bytes));
				} catch {
					throw new Error('this paste is binary; use cloakbin get <link> --save <file>');
				}
			})
		);
		return server;
	};

	serveStdio(createServer, {
		onerror: (err) => process.stderr.write(`cloakbin mcp: ${err.message}\n`)
	});
	process.stderr.write(`cloakbin mcp: serving on stdio (server ${flags.host})\n`);
	return 0;
}
