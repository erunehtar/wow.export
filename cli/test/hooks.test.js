const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const host = require('../src/host');
const hooks = require('../src/hooks');
const output = require('../src/output');
const { ModelRegistry } = require('../src/registry');

const core = host.start();
const dir = createFolder('hooks');
output.useExportDirectory(dir);

const CSVWriter = host.requireApp('3D/writers/CSVWriter');
const JSONWriter = host.requireApp('3D/writers/JSONWriter');
const WMOExporter = host.requireApp('3D/exporters/WMOExporter');
const M3Loader = host.requireApp('3D/loaders/M3Loader');
const BufferWrapper = host.requireApp('buffer');
const listfile = host.requireApp('casc/listfile');

const HELPER = { isCancelled: () => false, setCurrentTaskName() {}, setCurrentTaskMax() {}, setCurrentTaskValue() {}, clearCurrentTask() {} };

const writePlacement = async file => {
	const csv = new CSVWriter(file);
	csv.addField('ModelFile');
	csv.addRow({ ModelFile: 'a.obj' });
	await csv.write();
	await output.flush();
	return fs.existsSync(file);
};

test('--no-export-placements leaves out the files of tiles, not those of WMOs', async () => {
	hooks.configure({ exportPlacements: false });
	assert.equal(await writePlacement(path.join(dir, 'adt_1_2_ModelPlacementInformation.csv')), false);
	assert.equal(await writePlacement(path.join(dir, 'inn_set0_ModelPlacementInformation.csv')), true);

	hooks.configure({});
	assert.equal(await writePlacement(path.join(dir, 'adt_1_2_ModelPlacementInformation.csv')), true);
});

test('JSON files are kept when overwriting is off', async () => {
	const file = path.join(dir, 'liquid.json');
	fs.writeFileSync(file, 'old');
	core.view.config.overwriteFiles = false;
	await new JSONWriter(file).write();
	await output.flush();
	assert.equal(fs.readFileSync(file, 'utf8'), 'old');

	core.view.config.overwriteFiles = true;
	await new JSONWriter(file).write();
	await output.flush();
	assert.equal(fs.readFileSync(file, 'utf8'), '{}\n');
});

test('files listed as incomplete count as missing', async () => {
	const generics = host.requireApp('generics');
	const file = path.join(dir, 'partial.csv');
	fs.writeFileSync(file, '');
	assert.equal(await generics.fileExists(file), true);
	hooks.configure({ incompleteFiles: [file.toUpperCase()] });
	assert.equal(await generics.fileExists(file), false);
	hooks.configure({});
});

const createGroup = (flags, triangleFlags) => ({
	flags,
	nameOfs: 0,
	renderBatches: [],
	vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
	normals: new Array(12).fill(0),
	uvs: [],
	indices: triangleFlags.flatMap((_, i) => [i, i + 1, i + 2]),
	materialInfo: triangleFlags.map(flags => ({ flags }))
});

// A loaded WMO with one collision group, one group without collision, and one doodad nobody has.
const createWMOExporter = () => {
	const exporter = new WMOExporter(new BufferWrapper(Buffer.alloc(0)), 1);
	const groups = [createGroup(0x1, [0x20, 0x04 | 0x20]), createGroup(0x0, [0x20]), createGroup(0x1, [0x08])];
	Object.assign(exporter.wmo, {
		loaded: true,
		groups,
		groupCount: groups.length,
		groupNames: { 0: 'group' },
		materials: [],
		doodadSets: [{ name: 'Set_$DefaultGlobal', firstInstanceIndex: 0, doodadCount: 1 }],
		doodads: [{ offset: 0, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 }],
		fileDataIDs: [777],
		getGroup: async i => groups[i]
	});
	exporter.setDoodadSetMask({ 0: { checked: true } });
	return exporter;
};

test('WMO export adds collision, reports lost doodads and runs once', async () => {
	listfile.addEntry(777, 'world/tree.m2');
	core.view.config.exportDirectory = dir;
	core.view.casc = { getFile: async () => { throw new Error('not in archive'); } };
	hooks.configure({});

	const out = path.join(dir, 'inn_set0.obj');
	await createWMOExporter().exportAsOBJ(out, HELPER);

	const collision = fs.readFileSync(path.join(dir, 'inn_set0.phys.obj'), 'utf8').split('\n');
	assert.equal(collision.filter(line => line.startsWith('v ')).length, 6);
	assert.equal(collision.filter(line => line.startsWith('f ')).length, 2);

	const [failed, ...others] = hooks.takeFailedDoodads();
	assert.deepEqual(others, []);
	assert.equal(failed.fileDataID, 777);
	assert.equal(failed.fileName, 'world/tree.m2');
	assert.equal(failed.error, 'not in archive');
	assert.deepEqual(hooks.takeFailedDoodads(), []);

	fs.rmSync(out);
	await createWMOExporter().exportAsOBJ(out, HELPER);
	assert.equal(fs.existsSync(out), false);
});

// A liquid of 2×1 tiles: the first dry, the second wet with the legacy nibble 4.
const createLiquid = () => ({
	vertX: 3,
	vertY: 2,
	tileX: 2,
	tileY: 1,
	vertices: [1, 2, 3, 4, 5, 6].map(height => ({ data: 0, height })),
	tiles: [0xF, 0x44],
	corner: [10, 20, 30],
	materialID: 0
});

const exportLiquidWMO = async (name, liquid) => {
	const exporter = createWMOExporter();
	exporter.wmo.groupNames = { 0: 'group', 6: 'Canals' };
	exporter.wmo.flags = 0x4;
	Object.assign(exporter.wmo.groups[1], { nameOfs: 6, flags: 0x1000, liquidType: 1344, liquid });
	const out = path.join(dir, `${name}_set0.obj`);
	await exporter.exportAsOBJ(out, HELPER);
	return path.join(dir, `${name}_set0.liquid.json`);
};

test('WMO liquid is written beside the WMO, in its native frame and with its type resolved', async () => {
	core.view.config.mapsIncludeLiquid = true;
	hooks.configure({});

	const file = await exportLiquidWMO('canal', createLiquid());
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
		fileDataID: 1,
		tileSize: 4.1666665,
		groups: [{
			index: 1,
			name: 'Canals',
			liquidType: 1344,
			groupLiquid: 1344,
			corner: [10, 20, 30],
			tilesX: 2,
			tilesY: 1,
			heights: [1, 2, 3, 4, 5, 6],
			tiles: [0xF, 0x44]
		}]
	});

	const dry = createLiquid();
	dry.tiles = [0xF, 0xF];
	assert.equal(fs.existsSync(await exportLiquidWMO('dry', dry)), false);
	assert.equal(fs.existsSync(await exportLiquidWMO('none', undefined)), false);

	core.view.config.mapsIncludeLiquid = false;
	assert.equal(fs.existsSync(await exportLiquidWMO('off', createLiquid())), false);
	core.view.config.mapsIncludeLiquid = true;
});

test('WMO liquid types are converted as TrinityCore does', () => {
	const cases = [
		// [groupLiquid, rootFlags, groupFlags, tiles, expected]
		[5, 0x4, 0, [], 13],
		[5, 0x4, 0x80000, [], 14],
		[4, 0x4, 0, [], 20],
		[7, 0x4, 0, [], 19],
		[1344, 0x4, 0, [], 1344],
		[15, 0, 0, [0xF, 0x40], 13],
		[15, 0, 0, [0xF], 0],
		[2, 0, 0, [], 19],
		[3, 0, 0, [], 20],
		[0, 0, 0, [], 13]
	];

	for (const [groupLiquid, rootFlags, groupFlags, tiles, expected] of cases)
		assert.equal(hooks.resolveLiquidType(groupLiquid, rootFlags, groupFlags, tiles), expected, `${groupLiquid}, root ${rootFlags}, group ${groupFlags}`);
});

test('a model that failed fails for everyone who needs it', async () => {
	hooks.configure({});
	const out = path.join(dir, 'broken_set0.obj');
	const broken = createWMOExporter();
	broken.wmo.getGroup = async () => { throw new Error('bad group'); };
	await assert.rejects(broken.exportAsOBJ(out, HELPER), /bad group/);
	await assert.rejects(createWMOExporter().exportAsOBJ(out, HELPER), /bad group/);
});

test('M3 collision is read and converted to the axes of the app', () => {
	const chunk = (id, data) => {
		const header = Buffer.alloc(8);
		header.write(id, 0, 'latin1');
		header.writeUInt32LE(data.length, 4);
		return Buffer.concat([header, data]);
	};

	const data = Buffer.concat([
		chunk('CPOS', Buffer.from(new Float32Array([1, 2, 3]).buffer)),
		chunk('????', Buffer.alloc(5)),
		chunk('CINX', Buffer.from(new Uint16Array([0, 0, 0]).buffer))
	]);

	const loader = new M3Loader(new BufferWrapper(data));
	loader.parseChunk_M3CL(data.length);
	assert.deepEqual([...loader.collisionPositions], [1, 3, -2]);
	assert.deepEqual([...loader.collisionIndices], [0, 0, 0]);
	assert.equal(loader.data.offset, data.length);
});

test('registry: one owner, everyone else waits for the result', async () => {
	const registry = new ModelRegistry();
	assert.equal(await registry.claim('a', 1), null);
	const waiting = registry.claim('a', 2);
	registry.settle('a', null);
	assert.deepEqual(await waiting, { error: null });

	assert.equal(await registry.claim('b', 1, { fileDataID: 5 }), null);
	assert.deepEqual(registry.abandon(1, 'worker died'), [{ fileDataID: 5 }]);
	assert.deepEqual(await registry.claim('b', 2), { error: 'worker died' });
	assert.deepEqual(await registry.claim('a', 2), { error: null });
});
