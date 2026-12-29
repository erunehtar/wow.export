require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const { stripVTControlCharacters } = require('util');
const { Wizard, CONFIRM } = require('../src/wizard-state');
const { draw } = require('../src/wizard-view');
const { askExportOptions, ListLoader } = require('../src/interactive');

const BUILDS = [
	{ product: 'wow_classic_era', version: '1.15.9.1', label: 'Classic Era 1.15.9.1' },
	{ product: 'wowf', version: '1.60.1.1', label: 'Forever 1.60.1.1' }
];

const CONTENTS = {
	maps: [
		{ id: 0, name: 'Eastern Kingdoms', directory: 'azeroth', tiles: 736 },
		{ id: 1, name: 'Kalimdor', directory: 'kalimdor', tiles: 988 },
		{ id: 36, name: 'Deadmines', directory: 'deadmines', tiles: 0 },
		{ id: 2991, name: 'Zephras Isle', directory: '2991', tiles: 1 }
	],
	tables: ['AreaTable', 'Map', 'TaxiNodes'],
	locales: [{ locale: 'enUS', installed: false }, { locale: 'koKR', installed: false }, { locale: 'deDE', installed: true }]
};

const FOLDERS = {
	'': ['C:', 'D:'],
	'C:\\': ['$Recycle.Bin', 'WoW', 'Windows', 'Program Files', 'Program Files (x86)'],
	'C:/': ['WoW']
};

const create = previous => new Wizard({
	regions: [{ tag: 'eu', name: 'Europe' }, { tag: 'us', name: 'Americas' }],
	locales: [{ value: 'enUS', label: 'English' }, { value: 'koKR', label: 'Korean' }, { value: 'deDE', label: 'German' }, { value: 'itIT', label: 'Italian' }],
	previous,
	checkPath: value => value === 'C:\\WoW' ? null : 'No installation',
	listFolders: parent => FOLDERS[parent] ?? []
});

const NAMED = ['up', 'down', 'left', 'right', 'return', 'escape', 'tab', 'backspace', 'home', 'end', 'delete', 'pagedown'];

/** Press keys by name; anything else is typed as text. */
const press = (wizard, ...keys) => {
	for (const key of keys) {
		if (key === 'space') {
			wizard.press({ name: 'space', sequence: ' ' });
		} else if (key === 'shift+tab') {
			wizard.press({ name: 'tab', shift: true });
		} else if (NAMED.includes(key)) {
			wizard.press({ name: key, sequence: '\x1b' });
		} else {
			for (const sequence of key)
				wizard.press({ name: sequence === ' ' ? 'space' : sequence.toLowerCase(), sequence });
		}
	}
};

const tabNames = wizard => wizard.getVisibleTabs().map(tab => tab.id);
const itemLabels = wizard => wizard.getRows().filter(row => row !== CONFIRM).map(item => item.label);
const currentLabel = wizard => {
	const row = wizard.getRows()[wizard.cursor];
	return row === CONFIRM ? 'Confirm' : row.label;
};

/** A wizard answered up to and including the content tab. */
const createAtMaps = () => {
	const wizard = create();
	press(wizard, 'down', 'return', 'return'); // Download, Americas
	wizard.setBuilds(BUILDS);
	press(wizard, 'down', 'return'); // Forever
	wizard.setContents(CONTENTS);
	press(wizard, 'space', 'end', 'return'); // Terrain, Confirm
	assert.equal(wizard.tab, 'maps');
	return wizard;
};

test('clean-up is asked last, with the previous answer filled in', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'end', 'return', 'end', 'return', 'D:\\out', 'return', 'return');
	assert.equal(wizard.tab, 'cleanup');
	wizard.setCleanupSize('Right now: 3 files, 12 MB.');
	assert.match(draw(wizard, { color: false }).join(' ').replace(/\s+/g, ' '), /14 days.*30 days.*Right now: 3 files, 12 MB\./);

	press(wizard, 'down', 'return');
	assert.equal(wizard.tab, 'export');
	assert.match(draw(wizard, { color: false }).join('\n'), /Clean-up  No/);
	assert.equal(wizard.getExportOptions().clean, false);

	const next = create(wizard.getAnswers());
	assert.equal(next.tab, 'source');
	assert.equal(next.answers.cleanup, 'no');
});

test('radio list: choosing goes on to the next question, then the next tab', () => {
	const wizard = create();
	assert.deepEqual(tabNames(wizard), ['source', 'build', 'content', 'output', 'cleanup', 'export']);

	press(wizard, 'down', 'space');
	assert.equal(wizard.question.id, 'region');
	assert.equal(currentLabel(wizard), 'Americas');
	assert.equal(wizard.getBuildsRequest(), null);

	press(wizard, 'return');
	assert.equal(wizard.tab, 'build');
	assert.deepEqual(wizard.getBuildsRequest(), { source: 'remote', region: 'us' });
});

test('text field: arrows move the text cursor, Enter checks', () => {
	const wizard = create();
	press(wizard, 'return');
	assert.equal(wizard.question.id, 'localPath');

	press(wizard, '"C:\\oW"', 'left', 'left', 'left', 'W', 'home', 'right', 'end');
	assert.equal(wizard.answers.localPath, '"C:\\WoW"');
	assert.equal(wizard.tab, 'source');

	press(wizard, 'return');
	assert.equal(wizard.answers.localPath, 'C:\\WoW');
	assert.equal(wizard.tab, 'build');

	press(wizard, 'left', 'return', 'x', 'return');
	assert.equal(wizard.tab, 'source');
	assert.equal(wizard.message, 'No installation');
	assert.equal(wizard.getBuildsRequest(), null);

	press(wizard, 'escape');
	assert.equal(wizard.question.id, 'source');
});

test('text field: Tab completes folders', () => {
	const wizard = create();
	press(wizard, 'return', 'tab');
	assert.deepEqual(wizard.suggestions, ['C:', 'D:']);
	assert.match(draw(wizard, { color: false }).join('\n'), /^  > \|[^]*Tab auto-completes the path/m);

	press(wizard, 'c', 'tab');
	assert.equal(wizard.answers.localPath, 'C:\\');
	assert.deepEqual(wizard.suggestions, []);

	press(wizard, 'tab');
	assert.deepEqual(wizard.suggestions, ['Program Files', 'Program Files (x86)', 'Windows', 'WoW']);
	assert.match(draw(wizard, { color: false }).join('\n'), /Program Files \(x86\)/);

	press(wizard, 'pro', 'tab');
	assert.equal(wizard.answers.localPath, 'C:\\Program Files');
	assert.equal(wizard.suggestions.length, 2);

	press(wizard, 'x', 'tab');
	assert.equal(wizard.answers.localPath, 'C:\\Program Filesx');
	assert.equal(wizard.message, 'No folder starts like that.');

	press(wizard, ...Array(14).fill('backspace'), 'wo', 'tab');
	assert.equal(wizard.answers.localPath, 'C:\\WoW\\');
	assert.equal(wizard.message, 'World of Warcraft found. Press Enter.');

	press(wizard, 'return');
	assert.equal(wizard.answers.localPath, 'C:\\WoW');
	assert.equal(wizard.tab, 'build');
});

test('text field: Tab completes at the text cursor, with quotes and forward slashes', () => {
	const wizard = create();
	press(wizard, 'return', '"C:/w/x"', 'left', 'left', 'left', 'tab');
	assert.equal(wizard.answers.localPath, 'C:/WoW/x');
	assert.equal(wizard.cursor, 'C:/WoW/'.length);

	press(wizard, 'down', 'shift+tab');
	assert.equal(wizard.tab, 'source');
});

test('the folder of a drive keeps its separator', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'end', 'return', 'end', 'return', 'd', 'tab', 'return');
	assert.equal(wizard.answers.out, 'D:\\');
});

test('text field: spaces are text', () => {
	const wizard = create();
	press(wizard, 'return', 'C:\\Program Files');
	assert.equal(wizard.answers.localPath, 'C:\\Program Files');
});

test('tick list: Space and Enter tick, only Confirm goes on', () => {
	const wizard = createAtMaps();
	assert.deepEqual(itemLabels(wizard), ['Eastern Kingdoms', 'Kalimdor', 'Zephras Isle']);
	assert.match(draw(wizard, { color: false }).join('\n'), /Kalimdor  mapID 1, 988 tiles, folder kalimdor/);

	press(wizard, 'return', 'down', 'space');
	assert.deepEqual(wizard.answers.maps, ['0', '1']);
	press(wizard, 'return');
	assert.deepEqual(wizard.answers.maps, ['0']);
	press(wizard, 'up', 'return');
	assert.deepEqual(wizard.answers.maps, []);
	assert.equal(wizard.tab, 'maps');

	press(wizard, 'end');
	assert.equal(currentLabel(wizard), 'Confirm');
	press(wizard, 'space');
	assert.equal(wizard.tab, 'maps');
	press(wizard, 'return');
	assert.equal(wizard.tab, 'maps');
	assert.equal(wizard.message, 'Tick at least one');

	press(wizard, 'home', 'space', 'up', 'return');
	assert.equal(wizard.tab, 'terrain');
	assert.equal(wizard.countTiles(), 736);
});

test('tick list: Tab goes to Confirm and back to the same item', () => {
	const wizard = createAtMaps();
	press(wizard, 'down', 'space', 'tab');
	assert.equal(currentLabel(wizard), 'Confirm');
	press(wizard, 'tab');
	assert.equal(currentLabel(wizard), 'Kalimdor');
	press(wizard, 'end', 'tab');
	assert.equal(currentLabel(wizard), 'Kalimdor');
	assert.equal(wizard.tab, 'maps');

	// Typing a filter goes back to the list by itself.
	press(wizard, 'tab', 'zeph');
	assert.equal(currentLabel(wizard), 'Zephras Isle');
	press(wizard, 'tab', 'tab');
	assert.equal(currentLabel(wizard), 'Zephras Isle');

	press(wizard, 'tab', 'return');
	assert.equal(wizard.tab, 'terrain');
	assert.deepEqual(wizard.answers.maps, ['1']);
});

test('tick list: Delete unticks everything, also what the filter hides', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'down', 'space', 'zeph', 'delete');
	assert.deepEqual(wizard.answers.maps, []);
	assert.equal(wizard.message, 'Unticked all 2.');
	assert.equal(wizard.filter, 'zeph');
	assert.equal(wizard.isAnswered('maps'), false);
	assert.match(draw(wizard, { columns: 80, color: false }).join('\n'), /Del untick all.*change tab/);

	press(wizard, 'delete');
	assert.equal(wizard.message, null);

	// Nothing is lost while the list is still loading, or in a radio list.
	press(wizard, 'space');
	wizard.setListState('contents', { status: 'loading' });
	press(wizard, 'delete');
	assert.deepEqual(wizard.answers.maps, ['2991']);
	press(wizard, 'escape', 'left', 'left', 'delete');
	assert.ok(wizard.answers.build);
});

test('filter: ignores spaces, keeps ticks, Space still ticks, Esc clears and then goes back', () => {
	const wizard = createAtMaps();
	press(wizard, 'down', 'space', 'easternk');
	assert.deepEqual(itemLabels(wizard), ['Eastern Kingdoms']);
	press(wizard, 'space');
	assert.equal(wizard.filter, 'easternk');
	assert.deepEqual(wizard.answers.maps, ['1', '0']);

	press(wizard, 'backspace');
	assert.equal(wizard.filter, 'eastern');
	press(wizard, 'escape');
	assert.equal(wizard.filter, '');
	assert.equal(currentLabel(wizard), 'Eastern Kingdoms');
	assert.equal(wizard.tab, 'maps');

	press(wizard, '2991');
	assert.equal(currentLabel(wizard), 'Zephras Isle');
	press(wizard, 'escape', 'escape');
	assert.equal(wizard.tab, 'content');
});

test('tabs: arrows move freely and keep answers, tabs that do not apply are hidden', () => {
	const wizard = createAtMaps();
	press(wizard, 'space');
	assert.deepEqual(tabNames(wizard), ['source', 'build', 'content', 'maps', 'terrain', 'output', 'cleanup', 'export']);

	press(wizard, 'left', 'left', 'left');
	assert.equal(wizard.tab, 'source');
	press(wizard, 'right', 'right', 'down', 'space');
	assert.deepEqual(tabNames(wizard), ['source', 'build', 'content', 'maps', 'tables', 'terrain', 'output', 'cleanup', 'export']);

	press(wizard, 'up', 'space');
	assert.deepEqual(tabNames(wizard), ['source', 'build', 'content', 'tables', 'output', 'cleanup', 'export']);
	press(wizard, 'space');
	assert.deepEqual(wizard.answers.maps, ['0']);
});

test('languages: several can be ticked, and those not installed are marked', () => {
	const choose = source => {
		const wizard = create();
		press(wizard, ...source);
		wizard.setBuilds(BUILDS);
		press(wizard, 'down', 'return');
		wizard.setContents(CONTENTS);
		press(wizard, 'down', 'space', 'tab', 'return', 'space', 'tab', 'return'); // Tables, AreaTable
		assert.equal(wizard.question.id, 'locales');
		return wizard;
	};

	const remote = choose(['down', 'return', 'return']);
	assert.deepEqual(itemLabels(remote), ['English', 'Korean', 'German']);
	assert.doesNotMatch(draw(remote, { color: false }).join('\n'), /installed|downloaded/);

	const local = choose(['return', 'C:\\WoW', 'return']);
	assert.deepEqual(itemLabels(local), ['German', 'English', 'Korean']);
	const text = draw(local, { color: false }).join('\n');
	assert.match(text, /\[ \] German  installed/);
	assert.match(text, /\[x\] English  will be downloaded/);

	press(local, 'space', 'tab', 'return');
	assert.equal(local.question.id, 'format');
	assert.deepEqual(local.getExportOptions().locales, ['enUS', 'deDE']);

	// A language that another build lacks is dropped.
	local.setContents({ ...CONTENTS, locales: [{ locale: 'enUS', installed: true }] });
	assert.deepEqual(local.answers.locales, ['enUS']);
	assert.match(local.message, /German/);
});

test('changing the build keeps what still exists and says what does not', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'down', 'space', 'end', 'return');
	assert.equal(wizard.isAnswered('maps'), true);

	press(wizard, 'left', 'left', 'left', 'up', 'return');
	assert.equal(wizard.getContentsRequest().product, 'wow_classic_era');
	wizard.setListState('contents', { status: 'loading' });
	assert.equal(wizard.isAnswered('maps'), false);

	wizard.setContents({ maps: CONTENTS.maps.filter(map => map.id !== 1), tables: [], locales: CONTENTS.locales });
	assert.deepEqual(wizard.answers.maps, ['0']);
	assert.match(wizard.message, /Kalimdor/);
	assert.equal(wizard.isAnswered('maps'), true);
});

test('changing the source drops a build it does not have, and follows an update', () => {
	const wizard = createAtMaps();
	wizard.setBuilds([BUILDS[0]]);
	assert.equal(wizard.answers.build, undefined);
	assert.equal(wizard.getContentsRequest(), null);
	assert.match(wizard.message, /wowf 1\.60\.1\.1 is not available/);

	const updated = createAtMaps();
	updated.setBuilds([{ ...BUILDS[1], version: '1.60.2.5' }]);
	assert.equal(updated.getBuild().version, '1.60.2.5');
	assert.match(updated.message, /now 1\.60\.2\.5/);
});

test('export starts only once nothing is missing', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'right', 'right', 'down', 'right');
	assert.equal(wizard.tab, 'export');
	press(wizard, 'return');
	assert.equal(wizard.outcome, null);
	assert.match(wizard.message, /Output/);
	assert.match(draw(wizard, { color: false }).join('\n'), /Output: Export folder Enter a folder/);

	press(wizard, 'left', 'left', 'D:\\my exports', 'return', 'down', 'return', 'return');
	assert.equal(wizard.tab, 'export');
	const text = draw(wizard, { columns: 400, rows: 60, color: false }).join('\n');
	assert.match(text, /736 tiles/);
	assert.ok(text.includes('wow.export-cli export --source remote --region us --product wowf --maps 0'), text);
	assert.ok(text.includes('--no-export-wmo'), text);
	assert.ok(text.includes('--out "D:\\my exports" --skip-existing'), text);

	press(wizard, 'return');
	assert.equal(wizard.outcome, 'export');
	const options = wizard.getExportOptions();
	assert.deepEqual(options.maps, ['0']);
	assert.deepEqual(options.tables, []);
	assert.deepEqual(Object.keys(options.terrain).filter(key => options.terrain[key]), ['holes']);
	assert.equal(options.skipExisting, true);
});

test('terrain: explains every choice at 80 columns, and keeps an earlier selection', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'tab', 'return');
	const lines = draw(wizard, { columns: 80, color: false });
	assert.ok(lines.some(line => line.includes('always exported, as one OBJ')));
	const items = lines.filter(line => /\[[ x]\] .* {2}/.test(line.slice(2)) && !line.includes('→'));
	assert.equal(items.length, 8);
	assert.ok(items.every(line => !line.includes('…')), items.join('\n'));

	assert.deepEqual(create({ terrain: ['wmo', 'm2'] }).answers.terrain, ['wmo', 'm2']);
});

test('terrain: what an option needs is ticked and unticked with it', () => {
	const wizard = createAtMaps();
	press(wizard, 'space', 'tab', 'return');
	const toggle = label => {
		press(wizard, 'home', ...Array(itemLabels(wizard).indexOf(label)).fill('down'), 'space');
		return [...wizard.answers.terrain].sort();
	};

	assert.deepEqual(toggle('Doodad sets'), ['holes', 'wmo', 'wmoSets']);
	assert.match(wizard.message, /Also ticked.*Buildings/);
	assert.deepEqual(toggle('Collision'), ['collision', 'holes', 'wmo', 'wmoSets']);
	assert.deepEqual(toggle('Objects (M2)'), ['collision', 'holes', 'm2', 'wmo', 'wmoSets']);
	assert.equal(wizard.message, null);

	assert.deepEqual(toggle('Buildings (WMO)'), ['collision', 'holes', 'm2']);
	assert.match(wizard.message, /Also unticked.*Doodad sets\./);
	assert.deepEqual(toggle('Objects (M2)'), ['holes']);
	assert.deepEqual(toggle('Placement lists'), ['holes', 'm2', 'placements', 'wmo']);

	const lines = draw(wizard, { columns: 80, color: false });
	assert.ok(lines.some(line => line.startsWith('    [ ] Doodad sets    OBJ')), lines.join('\n'));
});

test('previous answers are filled in again', () => {
	const first = createAtMaps();
	press(first, 'space', 'end', 'return', 'end', 'return', 'D:\\out', 'return', 'return', 'return');
	assert.equal(first.tab, 'export');

	const second = create(JSON.parse(JSON.stringify(first.getAnswers())));
	assert.deepEqual(second.getBuildsRequest(), { source: 'remote', region: 'us' });
	second.setBuilds(BUILDS);
	second.setContents(CONTENTS);
	assert.deepEqual(second.getMissing(), []);
	assert.deepEqual(second.getExportOptions(), first.getExportOptions());
	assert.ok(tabNames(second).slice(0, -1).every(tab => second.isAnswered(tab)));
});

test('damaged previous answers are ignored', () => {
	const wizard = create({ source: 'moon', content: 'terrain', terrain: ['wmo', 'cheese'] });
	assert.equal(wizard.isAnswered('source'), false);
	assert.deepEqual(wizard.answers.content, []);
	assert.deepEqual(wizard.answers.terrain, ['wmo']);
});

test('drawing fits the window and always shows the current tab', () => {
	const maps = Array.from({ length: 300 }, (_, id) => ({ id, name: `A map with quite a long name ${id}`, directory: `folder${id}`, tiles: 5 }));
	const wizard = createAtMaps();
	wizard.setContents({ ...CONTENTS, maps });

	for (const columns of [30, 50, 80, 160]) {
		for (const [i, tab] of tabNames(wizard).entries()) {
			while (wizard.tab !== tab) {
				const isBehind = i > tabNames(wizard).indexOf(wizard.tab);
				press(wizard, !isBehind ? 'shift+tab' : wizard.question.type === 'text' ? 'down' : 'right');
			}

			const lines = draw(wizard, { columns, rows: 24, color: false });
			const where = `${tab} at ${columns} columns`;
			const { label } = wizard.getVisibleTabs()[i];
			assert.ok(lines[0].includes(label), where);
			assert.equal(lines[1].indexOf('─'), lines[0].indexOf(label) - (tab === 'export' ? 0 : 4), where);
			assert.deepEqual(lines.filter(line => line.length >= columns), [], where);
			assert.ok(lines.length <= 24, `${where}: ${lines.length} lines`);
		}
	}
});

test('lists are loaded when their answers are known, and results that came too late are dropped', async () => {
	const requests = [];
	const run = (list, request, { signal }) => new Promise(resolve => requests.push({ list, request, signal, resolve }));
	const wizard = create();
	const loader = new ListLoader(wizard, () => {}, run);

	loader.update();
	assert.equal(requests.length, 0);

	press(wizard, 'down', 'return', 'return');
	loader.update();
	loader.update();
	assert.equal(requests.length, 1);

	press(wizard, 'left', 'return', 'home', 'return'); // Europe after all
	loader.update();
	assert.equal(requests.length, 2);
	assert.equal(requests[0].signal.aborted, true);

	requests[0].resolve([]);
	requests[1].resolve(BUILDS);
	await new Promise(setImmediate);
	assert.deepEqual(itemLabels(wizard), BUILDS.map(build => build.label));

	press(wizard, 'return');
	loader.update();
	assert.equal(requests[2].list, 'contents');
	assert.deepEqual(requests[2].request, { source: 'remote', region: 'eu', product: 'wow_classic_era', version: '1.15.9.1' });
});

test('the whole dialog works with real key presses', { timeout: 20000 }, async () => {
	const input = new PassThrough();
	const output = Object.assign(new PassThrough(), { columns: 100, rows: 40, isTTY: true });
	let screen = '';
	output.on('data', data => screen += data);

	const run = async list => list === 'builds' ? BUILDS : CONTENTS;
	const answer = askExportOptions({ input, output, run });

	const waitFor = async text => {
		while (!stripVTControlCharacters(screen).includes(text))
			await new Promise(resolve => setTimeout(resolve, 5));

		screen = '';
	};

	const steps = [
		['Where are the game files?', '\x1b[B\r'],
		['Which region?', '\r'],
		['Which build?', '\x1b[B\r'],
		['What do you want to export?', ' \x1b[A\r'],
		['Which maps?', 'kalim \x1b[B\r'],
		['What should the terrain include?', '\x1b[F\r'],
		['Export folder', 'D:\\a b\r'],
		['already exist', '\r'],
		['Delete old files', '\r'],
		['The same as a command', '\r']
	];

	for (const [text, keys] of steps) {
		await waitFor(text);
		input.write(keys);
	}

	const options = await answer;
	assert.equal(options.product, 'wowf');
	assert.deepEqual(options.maps, ['1']);
	assert.equal(options.out, 'D:\\a b');
	assert.equal(options.skipExisting, false);
});

test('the same command is shown in full after the export', async t => {
	const { COMMANDS, parse, toExportOptions } = require('../src/options');
	const args = ['--product', 'wowf', '--maps', '0,1', '--no-export-wmo', '--out', 'D:\\my exports', '--skip-existing'];
	const options = toExportOptions(parse(args, COMMANDS.export).values);

	const job = require('../src/job');
	const lines = [];
	t.mock.method(require('../src/interactive'), 'askExportOptions', async () => options);
	t.mock.method(job, 'runExport', async () => ({}));
	t.mock.method(job, 'getExitCode', () => 1);
	t.mock.method(job, 'printSummary', () => lines.push('summary'));

	const exitCode = await require('../src/commands').interactive({ info: text => lines.push(text) });
	assert.equal(exitCode, 1);
	assert.deepEqual(lines, [
		'summary',
		'The same as a command: wow.export-cli export --source remote --product wowf --maps 0,1 --no-export-wmo --out "D:\\my exports" --skip-existing'
	]);
});

test('Ctrl+C quits', { timeout: 20000 }, async () => {
	const input = new PassThrough();
	const output = Object.assign(new PassThrough(), { columns: 100, rows: 40, isTTY: true });
	output.resume();
	const answer = askExportOptions({ input, output, run: async list => list === 'builds' ? BUILDS : CONTENTS });
	setTimeout(() => input.write('\x03'), 100);
	assert.equal(await answer, null);
});
