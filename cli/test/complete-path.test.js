const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { completePath, listFolders } = require('../src/complete-path');

test('lists folders and links to folders, not files', () => {
	const dir = createFolder('complete');
	const parent = dir + path.sep;
	createFolder(path.join('complete', '_classic_era_'));
	fs.symlinkSync(path.join(dir, '_classic_era_'), path.join(dir, '_forever_'), 'junction');
	fs.writeFileSync(path.join(dir, '_file_'), '');

	assert.deepEqual(listFolders(parent).sort(), ['_classic_era_', '_forever_']);
	assert.deepEqual(listFolders(path.join(dir, 'missing') + path.sep), []);
	assert.equal(completePath(`${parent}_F`).text, `${parent}_forever_${path.sep}`);
});
