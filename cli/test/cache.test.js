require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const host = require('../src/host');
const cache = require('../src/cache');

host.start();
const BuildCache = host.requireApp('casc/build-cache');
const BufferWrapper = host.requireApp('buffer');
const { CACHE } = host.requireApp('constants');
const create = text => new BufferWrapper(Buffer.from(text));

test('stores and returns entries, and rejects damaged ones', async () => {
	const entry = new BuildCache('0'.repeat(32));
	assert.equal(await entry.getFile('key', CACHE.DIR_DATA), null);

	await entry.storeFile('key', create('hello'), CACHE.DIR_DATA);
	assert.equal((await entry.getFile('key', CACHE.DIR_DATA)).raw.toString(), 'hello');

	fs.writeFileSync(entry.getFilePath('key', CACHE.DIR_DATA), 'hellO');
	assert.equal(await entry.getFile('key', CACHE.DIR_DATA), null);
});

test('many writers of one entry leave it intact', async () => {
	const caches = Array.from({ length: 20 }, () => new BuildCache('0'.repeat(32)));
	await Promise.all(caches.map(e => e.storeFile('shared', create('same'), CACHE.DIR_DATA)));
	await cache.flush();
	assert.equal((await caches[0].getFile('shared', CACHE.DIR_DATA)).raw.toString(), 'same');
	assert.deepEqual(fs.readdirSync(CACHE.DIR_DATA).filter(e => e.endsWith('.tmp')), []);
});

test('decrypted files are tied to the keys they were decrypted with', async () => {
	const entry = new BuildCache('0'.repeat(32));
	cache.setDecryptionKeys('one key');
	await entry.storeFile('table.data', create('partly zeros'), CACHE.DIR_DATA);
	assert.notEqual(await entry.getFile('table.data', CACHE.DIR_DATA), null);

	cache.setDecryptionKeys('two keys');
	assert.equal(await entry.getFile('table.data', CACHE.DIR_DATA), null);
});
