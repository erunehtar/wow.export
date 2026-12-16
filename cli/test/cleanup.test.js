require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const host = require('../src/host');
const { LOG_DIR, DATA_DIR } = require('../src/paths');
const { findOldFiles, deleteOldFiles } = require('../src/cleanup');

host.start();
const BuildCache = host.requireApp('casc/build-cache');
const BufferWrapper = host.requireApp('buffer');
const { CACHE } = host.requireApp('constants');

const setAge = (file, days) => {
	const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
	fs.utimesSync(file, time, time);
};

const write = (file, days) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, '12345');
	setAge(file, days);
	return file;
};

test('deletes old logs and unused downloads, and nothing else', async () => {
	const entry = new BuildCache('0'.repeat(32));
	for (const key of ['unused', 'used']) {
		await entry.storeFile(key, new BufferWrapper(Buffer.from(key)), CACHE.DIR_DATA);
		for (const suffix of ['', '.sha1'])
			setAge(entry.getFilePath(key, CACHE.DIR_DATA) + suffix, 40);
	}

	await entry.getFile('used', CACHE.DIR_DATA); // Reading it makes it recent.

	const old = [
		write(path.join(LOG_DIR, '20260101-101010-123.log'), 15),
		write(path.join(CACHE.DIR_INDEXES, 'a.index'), 31)
	];
	const kept = [
		write(path.join(LOG_DIR, '20260102-101010-123.log'), 13),
		write(path.join(LOG_DIR, 'my notes.log'), 400),
		write(path.join(CACHE.DIR_INDEXES, 'b.index'), 29),
		write(path.join(CACHE.DIR_LISTFILE, 'listfile.txt'), 400),
		write(path.join(DATA_DIR, 'interactive.json'), 400),
		entry.getFilePath('used', CACHE.DIR_DATA)
	];

	assert.equal((await findOldFiles()).length, 4);
	assert.deepEqual(await deleteOldFiles(), { files: 4, bytes: 5 + 5 + 'unused'.length + 40 });
	assert.deepEqual([...old, entry.getFilePath('unused', CACHE.DIR_DATA)].filter(file => fs.existsSync(file)), []);
	assert.deepEqual(kept.filter(file => !fs.existsSync(file)), []);
	assert.notEqual(await entry.getFile('used', CACHE.DIR_DATA), null);
	assert.deepEqual(await deleteOldFiles(), { files: 0, bytes: 0 });
});
