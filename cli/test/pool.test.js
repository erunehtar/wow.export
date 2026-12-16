const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { WorkerPool, getDefaultJobs } = require('../src/pool');

const SCRIPT = path.join(__dirname, 'fixtures', 'fake-worker.js');
const outDir = createFolder('pool');

const createTiles = (...maps) => maps.map((id, index) => ({ map: { id }, index, name: `${id} ${index}` }));

const run = async (tiles, options = {}) => {
	const results = new Map();
	const exported = [];
	const controller = new AbortController();
	const pool = new WorkerPool(tiles, {
		jobs: 3,
		outDir,
		script: SCRIPT,
		setup: {},
		signal: controller.signal,
		onStatus: (slot, tile, text) => text.startsWith('exported') && exported.push(tile.name),
		onResult: async (slot, tile, result) => {
			assert.ok(!results.has(tile.name), `${tile.name} reported twice`);
			results.set(tile.name, result);
			options.afterResult?.(controller, pool);
		},
		onLog: () => {},
		...options
	});

	await pool.run();
	return { results, exported };
};

test('the default number of workers fits the computer and the work', () => {
	const GB = 1024 ** 3;
	assert.equal(getDefaultJobs(1000, { cores: 24, freeMemory: 64 * GB }), 8);
	assert.equal(getDefaultJobs(1000, { cores: 24, freeMemory: 12 * GB }), 4);
	assert.equal(getDefaultJobs(1000, { cores: 4, freeMemory: 64 * GB }), 2);
	assert.equal(getDefaultJobs(1000, { cores: 1, freeMemory: 1 * GB }), 1);
	assert.equal(getDefaultJobs(9, { cores: 24, freeMemory: 64 * GB }), 2);
	assert.equal(getDefaultJobs(1, { cores: 24, freeMemory: 64 * GB }), 1);
});

test('every tile is exported once, and so is a model they share', async () => {
	const { results, exported } = await run(createTiles(...Array(10).fill('ok')));
	assert.equal(results.size, 10);
	assert.ok([...results.values()].every(result => result.error === null));
	assert.equal(exported.length, 1);
});

test('a crash fails only the tile in progress; another worker continues', async () => {
	const { results } = await run(createTiles('crash', 'ok', 'ok', 'ok'), { jobs: 2 });
	assert.equal(results.size, 4);
	assert.match(results.get('crash 0').error, /worker stopped unexpectedly \(code 9\)/);
	assert.deepEqual([1, 2, 3].map(i => results.get(`ok ${i}`).error), [null, null, null]);
});

test('a model whose worker died is reported, and tiles waiting for it fail instead of hanging', async t => {
	process.env.FAKE_WORKER_DIES_EXPORTING = '1';
	t.after(() => delete process.env.FAKE_WORKER_DIES_EXPORTING);

	const { results } = await run(createTiles('ok', 'ok', 'ok'));
	assert.equal(results.size, 3);
	assert.ok([...results.values()].every(result => /stopped unexpectedly/.test(result.error)));

	const failedModels = [...results.values()].flatMap(result => result.failedModels ?? []);
	assert.deepEqual(failedModels.map(model => model.fileName), ['tree.m2']);
});

test('gives up when workers keep crashing, and reports every tile', async () => {
	const { results } = await run(createTiles(...Array(12).fill('crash')), { jobs: 2 });
	assert.equal(results.size, 12);
	assert.equal([...results.values()].filter(result => /too many workers crashed/.test(result.error)).length, 8);
});

test('starts no more workers than there is memory for', async () => {
	const slots = new Set();
	const { results } = await run(createTiles(...Array(10).fill('ok')), {
		getFreeMemory: () => 1024 ** 3,
		onStatus: slot => slots.add(slot)
	});
	assert.equal(results.size, 10);
	assert.equal(slots.size, 1);
});

test('reports why workers cannot start', async () => {
	const { results } = await run(createTiles('ok', 'ok'), { setup: { behaviour: 'cannot-start' } });
	assert.deepEqual([...results.values()].map(result => result.error), Array(2).fill('Not exported: no such build'));
});

test('stopping finishes the tiles in progress and starts no others', async () => {
	const { results } = await run(createTiles(...Array(30).fill('ok')), { jobs: 2, afterResult: controller => controller.abort() });
	assert.ok(results.size >= 1 && results.size < 30);
	assert.ok([...results.values()].every(result => result.error === null));
});

test('kill() ends a run at once', async () => {
	const { results } = await run(createTiles(...Array(30).fill('ok')), {
		jobs: 2,
		afterResult: (controller, pool) => {
			controller.abort();
			pool.kill();
		}
	});
	assert.ok(results.size < 30);
});
