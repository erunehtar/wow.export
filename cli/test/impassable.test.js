const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const host = require('../src/host');
const hooks = require('../src/hooks');
const output = require('../src/output');
const terrain = require('../src/export-terrain');
const { compare } = require('./compare');

const core = host.start();
const BufferWrapper = host.requireApp('buffer');
const listfile = host.requireApp('casc/listfile');

const MAP = { id: 0, name: 'Test', directory: 'test' };
const TERRAIN = { ...terrain.TERRAIN_DEFAULTS, wmo: false, m2: false };
const MCNK_HEADER_SIZE = 128;

const chunk = (id, ...data) => {
	const body = Buffer.concat(data);
	const header = Buffer.alloc(8);
	header.write([...id].reverse().join(''), 0, 'latin1');
	header.writeUInt32LE(body.length, 4);
	return Buffer.concat([header, body]);
};

/**
 * A root ADT with flat terrain.
 * @param {object} flags "indexX,indexY" -> flags of that chunk.
 * @param {boolean} [reversed] Store the chunks in the opposite order.
 */
const createRootADT = (flags, reversed = false) => {
	const chunks = [];
	for (let indexY = 0; indexY < 16; indexY++) {
		for (let indexX = 0; indexX < 16; indexX++) {
			const header = Buffer.alloc(MCNK_HEADER_SIZE);
			header.writeUInt32LE(flags[`${indexX},${indexY}`] ?? 0, 0);
			header.writeUInt32LE(indexX, 4);
			header.writeUInt32LE(indexY, 8);
			chunks.push(chunk('MCNK', header, chunk('MCVT', Buffer.alloc(145 * 4)), chunk('MCNR', Buffer.alloc(145 * 3))));
		}
	}

	return Buffer.concat(reversed ? chunks.reverse() : chunks);
};

const files = new Map();
core.view.casc = {
	getFileByName: async () => new BufferWrapper(Buffer.alloc(0)),
	getFile: async id => new BufferWrapper(files.get(id))
};

// Tile 1_<x> of the test map, with its game files.
const addTile = (x, { root, obj = Buffer.alloc(0) }) => {
	const contents = { '': root, _tex0: Buffer.alloc(0), _obj0: obj, _obj1: Buffer.alloc(0) };
	for (const [index, [suffix, data]] of Object.entries(contents).entries()) {
		const id = 1000 + x * 10 + index;
		files.set(id, data);
		listfile.addEntry(id, `world/maps/test/test_1_${x}${suffix}.adt`);
	}

	return 64 + x;
};

const setUp = (name, { overwrite = true } = {}) => {
	const outDir = createFolder(name);
	output.useExportDirectory(outDir);
	terrain.applyOptions({ outDir, overwrite, terrain: TERRAIN });
	hooks.configure({});
	return path.join(outDir, 'maps', 'test');
};

const exportTile = tile => terrain.exportTile(MAP, tile, () => {});
const readChunks = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, `adt_${id}.impassable.json`), 'utf8'));

test('flagged chunks are listed beside the OBJ, by indexY and then indexX', async () => {
	const dir = setUp('flagged');
	const flags = { '6,2': 0x2, '3,10': 0x2, '10,2': 0x10002, '2,10': 0x2 | 0x1, '15,0': 0x2 };
	const expected = {
		impassableChunks: [
			{ indexX: 15, indexY: 0 },
			{ indexX: 6, indexY: 2 },
			{ indexX: 10, indexY: 2 },
			{ indexX: 2, indexY: 10 },
			{ indexX: 3, indexY: 10 }
		]
	};

	assert.equal((await exportTile(addTile(1, { root: createRootADT(flags) }))).error, null);
	assert.equal(fs.existsSync(path.join(dir, 'adt_1_1.obj')), true);
	assert.deepEqual(readChunks(dir, '1_1'), expected);

	// The order does not depend on the order in the game file.
	assert.equal((await exportTile(addTile(2, { root: createRootADT(flags, true) }))).error, null);
	assert.deepEqual(readChunks(dir, '1_2'), expected);
});

test('a tile without flags gets an empty list', async () => {
	const dir = setUp('unflagged');
	assert.equal((await exportTile(addTile(3, { root: createRootADT({}) }))).error, null);
	assert.deepEqual(readChunks(dir, '1_3'), { impassableChunks: [] });
});

test('other flags do not make a chunk impassable', async () => {
	const dir = setUp('other-flags');
	assert.equal((await exportTile(addTile(4, { root: createRootADT({ '0,0': 0xFFFFFFFD, '1,0': 0x1, '2,0': 0x10000 }) }))).error, null);
	assert.deepEqual(readChunks(dir, '1_4'), { impassableChunks: [] });
});

test('a tile never gets the chunks of one that failed before it', async () => {
	const dir = setUp('failed');
	const version = Buffer.alloc(4);
	version.writeUInt32LE(17);

	// Fails after its terrain was read.
	const lateFailure = addTile(5, { root: createRootADT({ '1,1': 0x2 }), obj: chunk('MVER', version) });
	const good = addTile(6, { root: createRootADT({ '7,8': 0x2 }) });
	// Fails while its terrain is read.
	const earlyFailure = addTile(7, { root: chunk('MVER', version) });

	assert.match((await exportTile(lateFailure)).error, /Unexpected ADT version/);
	assert.equal((await exportTile(good)).error, null);
	assert.match((await exportTile(earlyFailure)).error, /Unexpected ADT version/);

	assert.deepEqual(readChunks(dir, '1_6'), { impassableChunks: [{ indexX: 7, indexY: 8 }] });
	assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.impassable.json')), ['adt_1_6.impassable.json']);
});

test('--skip-existing adds the file to an older export and keeps existing files', async () => {
	const dir = setUp('skip', { overwrite: false });
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'adt_1_8.obj'), 'old');
	const tile = addTile(8, { root: createRootADT({ '4,5': 0x2 }) });

	assert.equal((await exportTile(tile)).error, null);
	assert.equal(fs.readFileSync(path.join(dir, 'adt_1_8.obj'), 'utf8'), 'old');
	assert.deepEqual(readChunks(dir, '1_8'), { impassableChunks: [{ indexX: 4, indexY: 5 }] });

	fs.writeFileSync(path.join(dir, 'adt_1_8.impassable.json'), '"kept"');
	assert.equal((await exportTile(tile)).error, null);
	assert.equal(readChunks(dir, '1_8'), 'kept');
});

test('compare.js reports a missing file of an exported tile', () => {
	const exported = createFolder('compare/export');
	const reference = createFolder('compare/reference');
	for (const file of [path.join(exported, 'adt_1_2.obj'), ...['adt_1_2.obj', 'adt_1_2.impassable.json', 'adt_1_3.impassable.json'].map(name => path.join(reference, name))])
		fs.writeFileSync(file, '');

	assert.deepEqual(compare(exported, reference), { same: 1, different: [], extra: [], missing: ['adt_1_2.impassable.json'] });
});
