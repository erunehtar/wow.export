const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const host = require('../src/host');

host.start();

test('a mapped file keeps one buffer until it is mapped again or released', () => {
	const dir = createFolder('mmap');
	const write = text => {
		const file = path.join(dir, `${text}.dat`);
		fs.writeFileSync(file, text);
		return file;
	};

	const mapped = host.requireApp('mmap').create_virtual_file();
	assert.ok(mapped.mapFile(write('first')));
	assert.equal(Buffer.from(mapped.data).toString(), 'first');
	assert.equal(mapped.data, mapped.data);
	assert.equal(mapped.isMapped, true);

	mapped.unmap();
	assert.equal(mapped.data, null);

	assert.ok(mapped.mapFile(write('second')));
	assert.equal(Buffer.from(mapped.data).toString(), 'second');
	mapped.unmap();
});
