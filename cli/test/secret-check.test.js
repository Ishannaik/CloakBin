/** What counts as a credential for the MCP tools. Run: node test/secret-check.test.js */
import assert from 'node:assert/strict';
import { findSecret, isSecretPath } from '../src/secret-check.js';

let passed = 0;
const secretPaths = [
	'/a/.env',
	'/a/.env.local',
	'/a/prod.env',
	'/a/.envrc',
	'/home/u/.ssh/known_hosts',
	'/home/u/.aws/config',
	'/home/u/.docker/config.json',
	'/a/id_ed25519',
	'/a/TLS.KEY',
	'/a/terraform.tfstate',
	'/a/service-account-prod.json',
	'C:\\Users\\u\\.npmrc'
];
for (const path of secretPaths) {
	assert.equal(isSecretPath(path), true, path);
	passed++;
}
const plainPaths = [
	'/a/.env.example',
	'/a/build.log',
	'/a/id_ed25519.pub',
	'/a/src/env.ts',
	'/a/.docker/Dockerfile',
	'/a/environment.md',
	'/a/keys.md'
];
for (const path of plainPaths) {
	assert.equal(isSecretPath(path), false, path);
	passed++;
}

// Joined at run time so that secret scanners do not flag this file.
const abc = 'a1B2c3D4'.repeat(6);
const secrets = [
	['a private key', ['-----BEGIN OPENSSH ', 'PRIVATE KEY-----'].join('')],
	['a private key', ['-----BEGIN ', 'PRIVATE KEY-----'].join('')],
	['an AWS access key', `key AK${'IA'}${'ABCD1234'.repeat(2)} used`],
	['a GitHub token', `gh${'p_'}${abc.slice(0, 36)}`],
	['a Stripe live key', `sk_${'live_'}${abc.slice(0, 24)}`],
	['an npm token', `npm${'_'}${abc.slice(0, 36)}`],
	['a URL with a password', `postgres://app:${abc.slice(0, 12)}@db.internal/app`],
	['a secret value', `export DB_PASSWORD="${abc.slice(0, 12)}"`],
	['a secret value', `API_TOKEN=abc$def${'12345xyz'}`],
	['a secret value', `TOKEN=xk9*Lm2p${'Q7rT'}`],
	['a secret value', `DB_PASSWORD="ab(c)9${'d[e]f;g'}"`],
	['a secret value', `PASSWORD=Example-${'9f8e7d6c'}`],
	['a secret value', `PASSWORD=example-Prod-${'9f8e7d6c'}`],
	['a secret value', `PASSWORD=${'20394857'}`],
	['a secret value', `GET /cb?access_token=${abc.slice(0, 20)}&x=1`],
	['a secret value', `connecting with password=${abc.slice(0, 10)}`],
	['a secret value', `FOO=bar;API_KEY=${abc.slice(0, 12)}`]
];
for (const [kind, value] of secrets) {
	assert.deepEqual(findSecret(`first line\n${value}\n`), { kind, line: 2 }, value);
	passed++;
}
const plainTexts = [
	'GET http://localhost:5173/a:b@c 200',
	'const API_KEY = process.env.API_KEY;',
	'API_KEY=your-key-goes-here',
	'TOKEN=$GITHUB_TOKEN',
	'postgres://app:***@db/app',
	'https://github.com/a/b/commit/' + 'ab12'.repeat(10),
	'tokens used: 12345678901',
	'TOKEN=${TOKEN}',
	'API_KEY=<your key here>',
	'PASSWORD="********"',
	'SECRET_KEY=[REDACTED]',
	'API_KEY=YOUR_API_KEY',
	'MAX_TOKENS=100000000 total_tokens=12345678901',
	'PASSWORD_FILE=/run/secrets/db_password',
	'TOKEN_URL=https://login.example.com/oauth2/v2',
	'const API_KEY = getApiKey(config);',
	'const token = await fetchToken2(user1);',
	'<Form token={props.token1234} />',
	'token=props.session1.token',
	'next_page_token=CAUQAA12345xyz',
	'password=correct-horse is not checked',
	'client.connect(password=config.db1.password)',
	'if (password === expected1234) return;'
];
for (const text of plainTexts) {
	assert.equal(findSecret(text), null, text);
	passed++;
}

for (const unit of [
	'a',
	'A',
	'a.',
	'A_',
	'a:',
	'a://',
	' ',
	'sk-',
	'TOKEN=',
	'x\n',
	'token=a.b ',
	'token_',
	' token= '
]) {
	const text = unit.repeat(Math.ceil(2_000_000 / unit.length));
	const start = performance.now();
	findSecret(text);
	const ms = performance.now() - start;
	console.log(`  ${JSON.stringify(unit)} x 2 MB: ${Math.round(ms)} ms`);
	assert.ok(ms < 10_000, `slow on repeated ${JSON.stringify(unit)}: ${Math.round(ms)} ms`);
	passed++;
}
console.log(`${passed} passed, 0 failed`);
