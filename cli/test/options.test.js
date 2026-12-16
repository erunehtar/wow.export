require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const { COMMANDS, parse, toExportOptions, toArguments } = require('../src/options');
const { UsageError } = require('../src/errors');

const parseExport = (...args) => toExportOptions(parse(args, COMMANDS.export).values);

test('defaults', () => {
	const options = parseExport('--out', 'x', '--maps', 'Azeroth, 1', '--map', '2991');
	assert.equal(options.source, 'remote');
	assert.deepEqual(options.maps, ['2991', 'Azeroth', '1']);
	assert.deepEqual(options.locales, ['enUS']);
	assert.equal(options.format, 'csv');
	assert.equal(options.skipExisting, false);
	assert.equal(options.clean, true);
	assert.deepEqual(options.terrain, {
		wmo: true, wmoSets: true, m2: true, collision: true, liquids: true, placements: true, foliage: false, holes: true
	});
});

test('terrain flags can be switched off and on', () => {
	const { terrain } = parseExport('--out', 'x', '--no-export-m2', '--export-foliage', '--no-include-holes');
	assert.equal(terrain.m2, false);
	assert.equal(terrain.foliage, true);
	assert.equal(terrain.holes, false);
});

test('mistakes are usage errors', () => {
	for (const args of [
		['--out', 'x', '--terrain-quality', 'none'],
		['--out', 'x', '--export-game-objects'],
		['--out', 'x', '--no-skip-existing'],
		['--out', 'x', '--no-maps'],
		['--out', 'x', '--format', 'sql'],
		['--out', 'x', '--jobs', '0'],
		['--out', 'x', '--jobs', 'many'],
		['--out', 'x', '--local-path', 'y'],
		['--out'],
		[]
	])
		assert.throws(() => parseExport(...args), UsageError, args.join(' '));
});

test('options survive the trip to a command line and back', () => {
	const options = parseExport('--source', 'local', '--local-path', 'C:/Program Files/WoW', '--product', 'wowf', '--version', '1.60.1.71427',
		'--maps', '0,1', '--no-export-wmo', '--export-foliage', '--tables', 'AreaTable', '--locale', 'deDE,frFR', '--format', 'lua',
		'--out', 'D:/my exports', '--skip-existing', '--jobs', '3', '--no-clean');

	const [command, ...args] = toArguments(options);
	assert.equal(command, 'export');
	assert.deepEqual(parseExport(...args), options);
});
