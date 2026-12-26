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
	]
];

// NAME=value. Only the name is matched here; isSecretValue decides about the value.
const ASSIGNMENT =
	/(?:^|[\s;&?,"'])([A-Za-z0-9_-]{0,40}(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_-]{0,40})([ \t]{0,4}=[ \t]{0,4})(?:"([^"\n]{8,512})"|'([^'\n]{8,512})'|([^\s"'=][^\s"']{7,511}))/gi;
// Names that describe a secret but do not hold it.
const NOT_THE_SECRET =
	/[_-](?:file|path|dir|url|uri|name|type|count|limit|length|ttl|expiry|expires|expires_in|endpoint)$/i;
// In lower case only names that are clearly credentials: next_page_token=... is normal in logs.
const LOWER_CASE_NAME =
	/(?:^|[_-])(?:password|passwd|api[_-]?key)$|^(?:token|secret)$|(?:^|[_-])(?:client|app)[_-]?secret$|(?:^|[_-])(?:access|auth|refresh|bearer|api)[_-]?token$/i;
const TEMPLATE = /^[$<*[{%(]/;
// The whole value is words, such as YOUR_API_KEY or changeme.
const PLACEHOLDER =
	/^(?:your|example|sample|dummy|change|replace|insert|placeholder|redacted|xxx)[-_. a-z]*$/i;
// A call such as getKey(), or a path such as config.db.password.
const CODE = /^(?:[\w$]+[?!]?\.)*[A-Za-z_$][\w$]*\(|^(?:[A-Za-z_$][\w$]*[?!]?\.)+[A-Za-z_$][\w$]*$/;

function isSecretValue(name, equals, quoted, bare) {
	if (NOT_THE_SECRET.test(name)) return false;
	// Unquoted, a trailing separator belongs to the text around the value.
	const value = quoted ?? bare.split('&')[0].replace(/[),;]+$/, '');
	if (value.length < 8 || TEMPLATE.test(value) || PLACEHOLDER.test(value)) return false;
	if (quoted === undefined && CODE.test(bare.replace(/[),;]+$/, ''))) return false;
	// MAX_TOKENS=100000000 is a number, but a password can be one too.
	if (/^\d+$/.test(value) && !/passw(?:or)?d$/i.test(name)) return false;
	if (/^[A-Z0-9_]+$/.test(name)) return true;
	// Code and prose use lower-case names, so ask for more: no spaces, letters and a digit.
	return (
		LOWER_CASE_NAME.test(name) &&
		(quoted !== undefined || equals === '=') &&
		/\d/.test(value) &&
		/[A-Za-z]/.test(value)
	);
}

function findAssignment(text) {
	ASSIGNMENT.lastIndex = 0;
	for (let m = ASSIGNMENT.exec(text); m; m = ASSIGNMENT.exec(text)) {
		const [whole, name, equals, double, single, bare] = m;
		const nameAt = m.index + whole.indexOf(name);
		if (isSecretValue(name, equals, double ?? single, bare)) return nameAt;
		// Go on inside this value: TOKEN_TYPE=x;API_KEY=... holds a second assignment.
		ASSIGNMENT.lastIndex = nameAt + name.length + equals.length;
	}
	return -1;
}

/**
 * The first known secret format in a text. Never returns the value itself.
 * @param {string} text
 * @returns {{ kind: string, line: number } | null}
 */
export function findSecret(text) {
	const found = SECRET_FORMATS.map(([kind, re]) => ({ kind, at: text.search(re) }));
	found.push({ kind: 'a secret value', at: findAssignment(text) });
	let first = null;
	for (const f of found) if (f.at !== -1 && (first === null || f.at < first.at)) first = f;
	if (!first) return null;
	return { kind: first.kind, line: text.slice(0, first.at).split('\n').length };
}
