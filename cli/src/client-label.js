/**
 * The X-CloakBin-Client header: which kind of client created a paste, such as claude-code/mcp.
 * It lets cloakbin.com count how many pastes come from coding agents.
 *
 * PRIVACY: the value is always two words from the fixed lists below. Text from the environment
 * or from an MCP client is only compared with known names and never sent.
 */
import { PUBLIC_ORIGINS } from './public-server.js';

export const CLIENT_HEADER = 'X-CloakBin-Client';

/**
 * Agent names in the AI_AGENT variable and in an MCP client's own name, in lower case.
 * @type {Record<string, string>}
 */
const AGENT_NAMES = {
	claude: 'claude-code',
	'claude-code': 'claude-code',
	cowork: 'cowork',
	cursor: 'cursor',
	'cursor-cli': 'cursor',
	'cursor-vscode': 'cursor',
	codex: 'codex',
	'codex-mcp-client': 'codex',
	gemini: 'gemini',
	'gemini-cli': 'gemini',
	'gemini-cli-mcp-client': 'gemini',
	copilot: 'copilot',
	'github-copilot': 'copilot',
	'github-copilot-cli': 'copilot',
	'github-copilot-developer': 'copilot',
	'jetbrains-iu-copilot-intellij': 'copilot',
	'jetbrains-jbc-copilot-intellij': 'copilot',
	'xcode-copilot-xcode': 'copilot',
	// WHY: in VS Code, Copilot is what calls MCP tools.
	'visual-studio-code': 'copilot',
	'visual-studio-code---insiders': 'copilot',
	opencode: 'opencode',
	antigravity: 'antigravity',
	'antigravity-client': 'antigravity',
	devin: 'devin',
	replit: 'replit'
};

/** @param {string} name */
function agentFromName(name) {
	const plain = name.trim().toLowerCase().replaceAll(' ', '-');
	// Some agents add their version, as in claude-code_2-1-354_agent or codex/1.2: drop it.
	const base = plain.split(/[_/@:]/)[0];
	return Object.hasOwn(AGENT_NAMES, base) ? AGENT_NAMES[base] : null;
}

/** @param {Record<string, string | undefined>} env */
function agentFromEnv(env) {
	const named = env.AI_AGENT?.trim();
	if (named) {
		const agent = agentFromName(named) ?? 'other-agent';
		return agent === 'claude-code' && env.CLAUDE_CODE_IS_COWORK ? 'cowork' : agent;
	}
	if (env.CURSOR_TRACE_ID || env.CURSOR_AGENT || env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec') {
		return 'cursor';
	}
	if (env.GEMINI_CLI) return 'gemini';
	if (env.CODEX_SANDBOX || env.CODEX_CI || env.CODEX_THREAD_ID) return 'codex';
	if (env.ANTIGRAVITY_AGENT) return 'antigravity';
	if (env.AUGMENT_AGENT) return 'other-agent';
	if (env.OPENCODE === '1' || env.OPENCODE_CLIENT) return 'opencode';
	if (env.CLAUDECODE || env.CLAUDE_CODE) {
		return env.CLAUDE_CODE_IS_COWORK ? 'cowork' : 'claude-code';
	}
	if (env.REPL_ID) return 'replit';
	if (env.COPILOT_CLI || env.COPILOT_AGENT_SESSION_ID) return 'copilot';
	return null;
}

/**
 * The header for a request that creates a paste, or no header at all.
 * @param {string} origin the server the request goes to
 * @param {object} client
 * @param {'cli' | 'mcp'} client.via
 * @param {string} [client.mcpClientName] the name the MCP client gave
 * @param {boolean} [client.track] `track` from config.json
 * @param {boolean} [client.terminal] whether a person can be at the terminal
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string>}
 */
export function clientHeader(origin, { via, mcpClientName, track, terminal }, env = process.env) {
	if (!PUBLIC_ORIGINS.includes(origin)) return {};
	const doNotTrack = env.DO_NOT_TRACK?.trim() ?? '';
	if (track === false || (doNotTrack !== '' && doNotTrack !== '0')) return {};

	let agent;
	if (via === 'mcp') {
		agent = agentFromName(mcpClientName ?? '') ?? agentFromEnv(env) ?? 'other-agent';
		if (agent === 'claude-code' && env.CLAUDE_CODE_IS_COWORK) agent = 'cowork';
	} else {
		agent = agentFromEnv(env) ?? (terminal ? 'person' : 'script');
	}
	return { [CLIENT_HEADER]: `${agent}/${via}` };
}
