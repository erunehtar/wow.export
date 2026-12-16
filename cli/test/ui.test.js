require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConsoleUI } = require('../src/ui');

test('the time left appears after 5%, then changes once per second, the count at once', t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });
	let screen = '';
	const stream = { isTTY: true, columns: 100, rows: 24, write: text => screen = text };
	const ui = new ConsoleUI({ stream, color: false });
	t.after(() => ui.close());

	const finishAfter = ms => {
		t.mock.timers.tick(ms);
		ui.finishTask('tile', false);
		t.mock.timers.tick(100);
		return screen;
	};

	// Nothing is said during the first 5%, and a slow start does not count.
	ui.startTasks(100, 'tiles');
	finishAfter(600_000);
	for (let i = 0; i < 3; i++)
		assert.doesNotMatch(finishAfter(900), /left/);

	const timeLeft = finishAfter(900).match(/about .* left/)[0];
	assert.match(timeLeft, /about 1m 3\ds left/);

	const second = finishAfter(200);
	assert.match(second, /6\/100/);
	assert.ok(second.includes(timeLeft), second);

	const third = finishAfter(1000);
	assert.match(third, /7\/100/);
	assert.ok(!third.includes(timeLeft), third);
});
