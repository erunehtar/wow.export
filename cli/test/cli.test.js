const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { toLua } = require('../src/export-tables');
const { ConsoleUI } = require('../src/ui');
const log = require('../src/log');

const SCRIPT = path.join(__dirname, '..', 'wow.export-cli.js');
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', input: '' });

test('wrong arguments exit with 2 and explain themselves on stderr', () => {
	for (const [args, message] of [
		[['nonsense'], /Unknown command: nonsense/],
		[['maps', '--nonsense'], /Unknown option '--nonsense'/],
		[['export', '--maps', '0'], /--out is required/],
		[['export', '--out', 'x'], /Nothing to export/],
		[['export', '--out', 'x', '--maps', '0', '--source', 'local'], /--local-path is required/],
		[['maps', '--source', 'local', '--local-path', createFolder('empty')], /Not a World of Warcraft installation/],
		[['maps', '--region', 'mars'], /Unknown region/],
		[['cache'], /cache clear/],
		[[], /Interactive mode needs a terminal/]
	]) {
		const { status, stdout, stderr } = run(...args);
		assert.match(stderr, message);
		assert.equal(stdout, '');
		assert.equal(status, 2, args.join(' '));
	}
});

test('help goes to stdout', () => {
	const { status, stdout } = run('export', '--help');
	assert.equal(status, 0);
	assert.match(stdout, /--skip-existing/);
});

test('Lua strings use brackets the data does not contain', () => {
	assert.equal(toLua('a;b\n', 'Build'), '-- Extracted from Build\nlocal csv = [[\na;b\n]]\n');
	assert.equal(toLua('a]]b\n', 'Build'), '-- Extracted from Build\nlocal csv = [=[\na]]b\n]=]\n');
});

test('known failures are recognised in the app\'s log lines', () => {
	assert.equal(log.classify('Failed to export x.obj [1]'), 'error');
	assert.equal(log.classify('Failed to download from x'), 'warning');
	assert.equal(log.classify('Exporting M2 model x'), 'info');
});

const createStream = isTTY => ({ isTTY, columns: 60, rows: 20, text: '', write(text) { this.text += text; } });

test('plain output has no colors or cursor movement', () => {
	const stream = createStream(false);
	const ui = new ConsoleUI({ stream });
	ui.startTasks(2, 'tiles');
	ui.setActivity(0, 'tile 1');
	ui.finishTask('tile 1', true);
	ui.error('broken');
	ui.close();
	assert.doesNotMatch(stream.text, /\x1b/);
	assert.match(stream.text, /\[1\/2\] tile 1 failed/);
	assert.match(stream.text, /ERROR broken/);
});

test('NO_COLOR keeps the progress display but drops colors', () => {
	process.env.NO_COLOR = '1';
	const stream = createStream(true);
	const ui = new ConsoleUI({ stream });
	delete process.env.NO_COLOR;
	ui.startTasks(2, 'tiles');
	ui.finishTask('tile 1', false);
	ui.error('broken');
	ui.close();
	assert.doesNotMatch(stream.text, /\x1b\[\d*m/);
	assert.match(stream.text, /1\/2 tiles {2}50%/);
});
