require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConsoleUI } = require('../src/ui');

test('the time left changes once per second, the count at once', t => {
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

	ui.startTasks(100, 'tiles');
	const first = finishAfter(2000);
	const timeLeft = first.match(/about .* left/)[0];

	const second = finishAfter(200);
	assert.match(second, /2\/100/);
	assert.ok(second.includes(timeLeft), second);

	const third = finishAfter(1000);
	assert.match(third, /3\/100/);
	assert.ok(!third.includes(timeLeft), third);
});
