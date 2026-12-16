const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const LAUNCHER = path.join(__dirname, '..', 'wow.export-cli.cmd');

// cmd.exe needs the whole command line in one extra pair of quotes.
const run = (commandLine, env = process.env) => spawnSync('cmd.exe', ['/d', '/s', '/c', `""${LAUNCHER}" ${commandLine}"`], {
	cwd: createFolder('somewhere else'),
	encoding: 'utf8',
	env,
	input: '',
	windowsVerbatimArguments: true
});

test('launcher', { skip: process.platform !== 'win32' }, async t => {
	await t.test('passes arguments with spaces and the exit code', () => {
		const { status, stderr } = run('maps --source local --local-path "C:\\no such folder\\World of Warcraft"');
		assert.match(stderr, /Not a World of Warcraft installation.*: C:\\no such folder\\World of Warcraft/);
		assert.equal(status, 2);
	});

	await t.test('does not wait for a key when it has arguments', () => {
		const { status, stdout } = run('--help');
		assert.doesNotMatch(stdout, /Press any key/);
		assert.equal(status, 0);
	});

	await t.test('waits for a key without arguments, also after an error', () => {
		const { status, stdout } = run('');
		assert.match(stdout, /Press any key/);
		assert.equal(status, 2);
	});

	await t.test('says so when Node is missing', () => {
		const { status, stderr } = run('--help', { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') });
		assert.match(stderr, /needs Node\.js/);
		assert.equal(status, 1);
	});
});
