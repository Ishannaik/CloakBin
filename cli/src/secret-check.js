/**
 * Checks that stop a program from sharing credentials by mistake.
 * WHY only well-known names and formats: a check that also fires on ordinary logs gets switched
 * off. It is a safety net, not a guarantee; it cannot spot every secret.
 */

const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.azure', 'gcloud']);

const SECRET_NAMES = new Set([
	'.envrc',
	'.npmrc',
	'.yarnrc.yml',
	'.pypirc',
	'.netrc',
	'_netrc',
	'.pgpass',
	'.my.cnf',
	'.htpasswd',
	'.git-credentials',
	'.dockercfg',
	'.vault-token',
	'.bash_history',
	'.zsh_history',
	'credentials',
	'credentials.json',
	'secrets.json',
	'secrets.yml',
	'secrets.yaml',
	'secrets.toml'
]);

const SECRET_NAME_PATTERNS = [
	/^\.env(\..+)?$/,
	/\.env$/,
	/^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
	/\.(pem|key|ppk|p8|p12|pfx|jks|keystore|kdbx|tfvars|tfstate)$/,
	/^service[-_]?account.*\.json$/
];

// Templates such as .env.example hold no real values. Their content is still checked.
const TEMPLATE_NAME = /^\.env\.(example|sample|template|dist)$/;

/**
 * Whether a path looks like a credential file, judged by its names only.
 * @param {string} path an absolute path
 */
export function isSecretPath(path) {
	const segments = path.toLowerCase().split(/[\\/]+/);
	const name = segments.pop() ?? '';
	if (segments.some((s) => SECRET_DIRS.has(s))) return true;
	if (segments.at(-1) === '.docker' && name === 'config.json') return true;
	if (TEMPLATE_NAME.test(name)) return false;
	return SECRET_NAMES.has(name) || SECRET_NAME_PATTERNS.some((re) => re.test(name));
}

// PERF: repeats are bounded, so a long line cannot make a pattern slow.
const SECRET_FORMATS = [
	['a private key', /-----BEGIN (?:[A-Z]{1,12} ){0,2}PRIVATE KEY(?: BLOCK)?-----/],
	['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
	['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22})/],
	['a GitLab token', /\bglpat-[A-Za-z0-9_-]{20}/],
	['a Slack token', /\bxox[abeprs]-[A-Za-z0-9-]{10}/],
	['a Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{16}/],
	['an API key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32}/],
	['an npm token', /\bnpm_[A-Za-z0-9]{36}/],
	['a Google API key', /\bAIza[A-Za-z0-9_-]{35}/],
	[
		'a URL with a password',
		/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/'"]{0,128}:[^\s:@/'"*$<{]{3,256}@/i
	],
	[
		'a secret value',
		/(?:^|\s)[A-Z0-9_]{0,40}(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]{0,40}[ \t]{0,4}=[ \t]{0,4}["']?(?!process\.|os\.|import\.|env\.|your|example|changeme|xxx)[^\s"'$<>*()[\]{};]{8,512}["']?(?=\s|$)/
	]
];

/**
 * The first known secret format in a text. Never returns the value itself.
 * @param {string} text
 * @returns {{ kind: string, line: number } | null}
 */
export function findSecret(text) {
	let first = null;
	for (const [kind, re] of SECRET_FORMATS) {
		const at = text.search(re);
		if (at !== -1 && (first === null || at < first.at)) first = { kind, at };
	}
	if (!first) return null;
	// A match may start with the newline before the value.
	const start = first.at + (/\s/.test(text[first.at]) ? 1 : 0);
	return { kind: first.kind, line: text.slice(0, start).split('\n').length };
}
