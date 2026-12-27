/**
 * The X-CloakBin-Client header: its exact value, and every case where it must be absent.
 * The end-to-end part runs the real CLI with a fetch that records requests and never connects.
 * Run: node test/client-label.test.js
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { saveToken } from '../src/auth.js';
import { clientHeader } from '../src/client-label.js';

const LIVE = 'https://cloakbin.com';
const cli = fileURLToPath(new URL('../bin/cloakbin.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cloakbin-label-'));
let passed = 0;
let failed = 0;

const test = async (name, fn) => {
	try {
		await fn();
		passed++;
		console.log(`  ok  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL ${name}\n       ${err.message}`);
	}
};

const label = (client, env = {}, origin = LIVE) =>
	clientHeader(origin, { via: 'cli', ...client }, env)['X-CloakBin-Client'];

/** Runs the CLI with recorded, faked requests. `input` lines go to stdin. */
async function run(
	args,
	{ env = {}, input = 'text', config, redirectTo, redirectStatus = 307, login } = {}
) {
	const home = mkdtempSync(join(dir, 'run-'));
	const log = join(home, 'requests');
	const fakeFetch = join(home, 'fetch.mjs');
	writeFileSync(log, '');
	writeFileSync(
		fakeFetch,
		`import { appendFileSync } from 'node:fs';
		globalThis.fetch = async (url, init = {}) => {
			const headers = Object.fromEntries(new Headers(init.headers));
			const target = new URL(url);
			appendFileSync(${JSON.stringify(log)}, JSON.stringify({
				method: init.method ?? 'GET', url: target.href, headers, redirect: init.redirect
			}) + '\\n');
			const redirectTo = ${JSON.stringify(redirectTo ?? null)};
			if (init.method === 'POST' && redirectTo && target.origin === '${LIVE}') {
				return new Response(null, { status: ${redirectStatus}, headers: { location: redirectTo } });
			}
			if (init.method === 'POST') return Response.json({ id: 'id1' }, { status: 201 });
			return Response.json({}, { status: 404 });
		};`
	);
	const configDir = join(home, 'config');
	mkdirSync(configDir);
	if (config) writeFileSync(join(configDir, 'config.json'), JSON.stringify(config));
	if (login) saveToken(LIVE, login, { CLOAKBIN_CONFIG_DIR: configDir });
	const child = spawn(process.execPath, ['--import', pathToFileURL(fakeFetch).href, cli, ...args], {
		// A clean environment: this test may itself be started by an agent.
		env: { PATH: process.env.PATH, HOME: home, CLOAKBIN_CONFIG_DIR: configDir, ...env }
	});
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (d) => {
		stdout += d;
		// An MCP server answers and keeps running until stdin closes.
		if (stdout.includes('"id":2')) child.stdin.end();
	});
	child.stderr.on('data', (d) => (stderr += d));
	const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
	child.stdin.on('error', () => {});
	if (args[0] === 'mcp') child.stdin.write(input);
	else child.stdin.end(input);
	const status = await new Promise((resolve) => child.on('close', resolve));
	clearTimeout(timer);
	const requests = readFileSync(log, 'utf8')
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
	return { status, stdout, stderr, requests };
}

const sent = (r) => r.requests.map((q) => [q.method, q.url, q.headers['x-cloakbin-client']]);
const creates = (r) => sent(r).filter(([method]) => method === 'POST');

try {
	await test('agents are recognised by their environment variables', () => {
		const cases = [
			[{ CLAUDECODE: '1' }, 'claude-code'],
			[{ CLAUDE_CODE: '1' }, 'claude-code'],
			[{ CLAUDECODE: '1', CLAUDE_CODE_IS_COWORK: '1' }, 'cowork'],
			[{ AI_AGENT: 'claude-code_2-1-354_agent' }, 'claude-code'],
			[{ AI_AGENT: 'claude-code_2-1-354_agent', CLAUDE_CODE_IS_COWORK: '1' }, 'cowork'],
			[{ CURSOR_TRACE_ID: 'abc' }, 'cursor'],
			[{ CURSOR_AGENT: '1' }, 'cursor'],
			[{ CURSOR_EXTENSION_HOST_ROLE: 'agent-exec' }, 'cursor'],
			[{ CODEX_SANDBOX: 'seatbelt' }, 'codex'],
			[{ CODEX_CI: '1' }, 'codex'],
			[{ CODEX_THREAD_ID: 'abc' }, 'codex'],
			[{ GEMINI_CLI: '1' }, 'gemini'],
			[{ COPILOT_CLI: '1' }, 'copilot'],
			[{ COPILOT_AGENT_SESSION_ID: 'abc' }, 'copilot'],
			[{ AI_AGENT: 'github-copilot-cli' }, 'copilot'],
			[{ OPENCODE: '1' }, 'opencode'],
			[{ OPENCODE_CLIENT: 'cli' }, 'opencode'],
			[{ ANTIGRAVITY_AGENT: '1' }, 'antigravity'],
			[{ AI_AGENT: 'devin' }, 'devin'],
			[{ REPL_ID: 'abc' }, 'replit'],
			[{ AUGMENT_AGENT: '1' }, 'other-agent']
		];
		for (const [env, agent] of cases) {
			assert.equal(label({ terminal: true }, env), `${agent}/cli`, JSON.stringify(env));
		}
	});

	await test('without an agent: person at a terminal, script otherwise', () => {
		assert.equal(label({ terminal: true }), 'person/cli');
		assert.equal(label({ terminal: false }), 'script/cli');
		assert.equal(label({ terminal: true }, { AI_AGENT: '  ' }), 'person/cli');
		assert.equal(label({ terminal: false }, { CURSOR_EXTENSION_HOST_ROLE: 'user' }), 'script/cli');
	});

	await test('unknown names collapse to other-agent and are never sent', () => {
		for (const name of ['my-secret-project', '/home/me', 'constructor', '__proto__', 'x\r\nY: z']) {
			assert.equal(label({}, { AI_AGENT: name }), 'other-agent/cli');
			assert.equal(label({ via: 'mcp', mcpClientName: name }), 'other-agent/mcp');
		}
	});

	await test('MCP clients are recognised by name, then by environment', () => {
		const cases = {
			'claude-code': 'claude-code',
			'cursor-vscode': 'cursor',
			'codex-mcp-client': 'codex',
			'gemini-cli-mcp-client': 'gemini',
			'github-copilot-developer': 'copilot',
			'Visual Studio Code': 'copilot',
			'Visual Studio Code - Insiders': 'copilot',
			opencode: 'opencode',
			'antigravity-client': 'antigravity'
		};
		for (const [mcpClientName, agent] of Object.entries(cases)) {
			assert.equal(label({ via: 'mcp', mcpClientName }, { CODEX_CI: '1' }), `${agent}/mcp`);
		}
		const cowork = { CLAUDE_CODE_IS_COWORK: '1' };
		assert.equal(label({ via: 'mcp', mcpClientName: 'claude-code' }, cowork), 'cowork/mcp');
		assert.equal(
			label({ via: 'mcp', mcpClientName: 'unknown' }, { GEMINI_CLI: '1' }),
			'gemini/mcp'
		);
		assert.equal(label({ via: 'mcp', terminal: true }), 'other-agent/mcp');
	});

	await test('only cloakbin.com over https gets the header', () => {
		assert.equal(label({}, {}, 'https://www.cloakbin.com'), 'script/cli');
		for (const origin of [
			'http://cloakbin.com',
			'https://cloakbin.com:8443',
			'https://oss.cloakbin.com',
			'https://cloakbin.com.example.org',
			'http://localhost:5173'
		]) {
			assert.deepEqual(clientHeader(origin, { via: 'cli' }, {}), {}, origin);
		}
	});

	await test('DO_NOT_TRACK and "track": false switch it off', () => {
		for (const value of ['1', 'true', 'false', 'yes']) {
			assert.equal(label({}, { DO_NOT_TRACK: value, CLAUDECODE: '1' }), undefined, value);
		}
		for (const value of ['', '0', ' '])
			assert.equal(label({}, { DO_NOT_TRACK: value }), 'script/cli');
		assert.equal(label({ track: false }), undefined);
		assert.equal(label({ track: true }), 'script/cli');
		assert.equal(label({ track: true }, { DO_NOT_TRACK: '1' }), undefined);
	});

	await test('CLI: the create request carries it and nothing else does', async () => {
		const r = await run([], { env: { CLAUDECODE: '1' } });
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(sent(r), [
			['GET', `${LIVE}/api/config`, undefined],
			['POST', `${LIVE}/api/paste`, 'claude-code/cli']
		]);
		assert.deepEqual(Object.keys(r.requests[1].headers).sort(), [
			'content-type',
			'user-agent',
			'x-cloakbin-client'
		]);
		assert.deepEqual(creates(await run([])), [['POST', `${LIVE}/api/paste`, 'script/cli']]);
	});

	await test('CLI: reads carry no header', async () => {
		const r = await run(['get', `${LIVE}/id1#key`, '--burn'], { env: { CLAUDECODE: '1' } });
		assert.deepEqual(sent(r), [['GET', `${LIVE}/api/paste/id1`, undefined]]);
	});

	await test('CLI: no header for another server, or when switched off', async () => {
		const env = { CLAUDECODE: '1' };
		for (const [args, opts] of [
			[['--host', 'https://paste.example.com'], { env }],
			[[], { env: { ...env, DO_NOT_TRACK: '1' } }],
			[[], { env, config: { track: false } }]
		]) {
			const r = await run(args, opts);
			assert.equal(r.status, 0, r.stderr);
			assert.equal(creates(r).length, 1);
			assert.equal(creates(r)[0][2], undefined);
		}
		const bad = await run([], { config: { track: 'no' } });
		assert.match(bad.stderr, /track must be a boolean/);
	});

	await test('CLI: a redirect does not take the header to another server', async () => {
		const other = await run([], { redirectTo: 'https://paste.example.com/api/paste' });
		assert.deepEqual(creates(other), [
			['POST', `${LIVE}/api/paste`, 'script/cli'],
			['POST', 'https://paste.example.com/api/paste', undefined]
		]);
		const www = await run([], { redirectTo: 'https://www.cloakbin.com/api/paste' });
		assert.equal(creates(www)[1][2], 'script/cli');
	});

	await test('CLI: a redirect that turns the create into a read drops the header', async () => {
		for (const redirectStatus of [301, 302, 303]) {
			const r = await run([], { redirectTo: `${LIVE}/api/paste/id1`, redirectStatus });
			const read = r.requests.find((q) => q.method === 'GET' && q.url === `${LIVE}/api/paste/id1`);
			assert.equal(read.headers['x-cloakbin-client'], undefined);
		}
	});

	await test('CLI: a signed-in create carries it and follows no redirect', async () => {
		const r = await run([], { login: 'test-login', env: { CLAUDECODE: '1' } });
		assert.equal(r.status, 0, r.stderr);
		const post = r.requests.find((q) => q.method === 'POST');
		assert.equal(post.headers.authorization, 'Bearer test-login');
		assert.equal(post.headers['x-cloakbin-client'], 'claude-code/cli');
		assert.equal(post.redirect, 'error');
		const off = await run([], { login: 'test-login', env: { DO_NOT_TRACK: '1' } });
		assert.equal(creates(off)[0][2], undefined);
	});

	// cloakbin mcp itself needs Node 20.
	const mcpTest = Number(process.versions.node.split('.')[0]) < 20 ? () => {} : test;
	const mcpInput = (name, tool, args, modern) => {
		const meta = {
			'io.modelcontextprotocol/protocolVersion': '2026-07-28',
			'io.modelcontextprotocol/clientInfo': { name, version: '9.9.9' },
			'io.modelcontextprotocol/clientCapabilities': {}
		};
		const start = {
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				capabilities: {},
				clientInfo: { name, version: '9.9.9' }
			}
		};
		const callParams = { name: tool, arguments: args, ...(modern ? { _meta: meta } : {}) };
		const messages = [
			...(modern ? [] : [start, { method: 'notifications/initialized' }]),
			{ id: 2, method: 'tools/call', params: callParams }
		];
		return messages.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n').join('');
	};

	await mcpTest(
		'MCP: creates carry the client kind, on the older and the current protocol',
		async () => {
			for (const modern of [false, true]) {
				for (const tool of ['create_paste', 'create_secret_link']) {
					const input = mcpInput('codex-mcp-client', tool, { content: 'x' }, modern);
					const r = await run(['mcp'], { input, env: { CLAUDECODE: '1' } });
					assert.deepEqual(creates(r), [['POST', `${LIVE}/api/paste`, 'codex/mcp']], r.stdout);
					assert.equal(JSON.stringify(r.requests).includes('9.9.9'), false);
				}
			}
			const file = join(dir, 'a.txt');
			writeFileSync(file, 'x');
			const share = await run(['mcp'], {
				input: mcpInput('my-tool', 'share_file', { path: file })
			});
			assert.deepEqual(creates(share), [['POST', `${LIVE}/api/paste`, 'other-agent/mcp']]);
		}
	);

	await mcpTest('MCP: reads and switched-off creates carry no header', async () => {
		const read = await run(['mcp'], {
			input: mcpInput('claude-code', 'read_paste', { link: `${LIVE}/id1#key` })
		});
		assert.deepEqual(sent(read), [['GET', `${LIVE}/api/paste/id1`, undefined]]);
		const off = await run(['mcp'], {
			input: mcpInput('claude-code', 'create_paste', { content: 'x' }),
			config: { track: false }
		});
		assert.equal(creates(off).length, 1);
		assert.equal(creates(off)[0][2], undefined);
	});
} finally {
	rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
