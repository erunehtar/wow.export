const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const incomplete = require('../src/incomplete');

createFolder('data');

const createResult = changes => ({ error: null, failedObjects: [], failedDoodads: [], ...changes });

test('files lacking models stay listed until the tile is exported completely', async () => {
	await incomplete.update('tile.csv', createResult());
	assert.deepEqual(incomplete.getFiles(), []);

	await incomplete.update('tile.csv', createResult({ failedDoodads: [{ wmoFile: 'inn.csv' }, { wmoFile: 'inn.csv' }] }));
	assert.deepEqual(incomplete.getFiles(), ['tile.csv', 'inn.csv']);

	// A crash says nothing about the files written before.
	await incomplete.update('tile.csv', createResult({ error: 'The worker stopped unexpectedly' }));
	assert.deepEqual(incomplete.getFiles(), ['tile.csv', 'inn.csv']);

	await incomplete.update('tile.csv', createResult());
	assert.deepEqual(incomplete.getFiles(), []);
});
