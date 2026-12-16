require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { selectBuild, getOutputDirectory, parseInstalledLocales } = require('../src/session');
const { UsageError } = require('../src/errors');

const BUILDS = [
	{ index: 0, product: 'wow', version: '12.1.7.71423', label: 'World of Warcraft 12.1.7.71423' },
	{ index: 2, product: 'wow_classic_era', version: '1.15.9.71313', label: 'World of Warcraft Classic Era 1.15.9.71313' },
	{ index: 3, product: 'wow_classic_era_ptr', version: '1.15.10.71321', label: 'PTR: World of Warcraft Classic Era 1.15.10.71321' }
];

test('a product code matches only that product', () => {
	assert.equal(selectBuild(BUILDS, { product: 'wow' }).index, 0);
	assert.equal(selectBuild(BUILDS, { product: 'wow_classic_era' }).index, 2);
});

test('a version can be given in part, but only whole numbers match', () => {
	assert.equal(selectBuild(BUILDS, { version: '1.15.9' }).index, 2);
	assert.throws(() => selectBuild(BUILDS, { version: '1.15.1' }), UsageError);
});

test('an exact name wins over a partial one', () => {
	assert.equal(selectBuild(BUILDS, { build: 'world of warcraft classic era 1.15.9.71313' }).index, 2);
});

test('an unclear choice is an error, not a guess', () => {
	assert.throws(() => selectBuild(BUILDS, {}), UsageError);
	assert.throws(() => selectBuild(BUILDS, { build: 'Classic Era' }), /several builds/);
	assert.equal(selectBuild([BUILDS[0]], {}).index, 0);
});

test('installed languages are those with text', () => {
	assert.deepEqual(parseInstalledLocales('Windows x86_64 US? enUS speech?:Windows x86_64 US? enUS text?:Windows deDE text?'), ['enUS', 'deDE']);
	assert.deepEqual(parseInstalledLocales(undefined), []);
});

test('output folder', () => {
	assert.equal(getOutputDirectory('out', BUILDS[0]), path.resolve('out', 'wow', '12.1.7.71423'));
	assert.throws(() => getOutputDirectory('out', { product: '../x', version: '1' }));
});
