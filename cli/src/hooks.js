// What the CLI adds to the app's classes at runtime, so their files stay as upstream wrote them.
// Everything wrapped here is checked first: a hook must not silently stop working after an update.
const path = require('path');
const log = require('./log');
const output = require('./output');
const { requireApp } = require('./host');
const { ModelRegistry } = require('./registry');

const PLACEMENT_SUFFIX = '_ModelPlacementInformation.csv';
const TILE_PLACEMENT = /[\\/]adt_\d+_\d+_ModelPlacementInformation\.csv$/;
const DOODAD_FAILURE_LOG = 'Failed to load doodad %d for %s: %s';

const WMO_GROUP_HAS_COLLISION = 0x1;
const WMO_MOPY_NO_COLLISION = 0x04;
const WMO_MOPY_COLLISION_FLAGS = 0x08 | 0x20;

const WMO_ROOT_USES_LIQUID_TYPE_IDS = 0x4;
const WMO_GROUP_IS_OCEAN = 0x80000;
const WMO_LIQUID_FROM_TILES = 15;
const WMO_LIQUID_WATER = 13;
const WMO_LIQUID_OCEAN = 14;
const WMO_LIQUID_MAGMA = 19;
const WMO_LIQUID_SLIME = 20;
const WMO_TILE_TYPE_MASK = 0xF;
const WMO_TILE_DRY = 0xF;
const WMO_LIQUID_TILE_SIZE = 4.1666665;

const TERRAIN_CHUNK_IMPASSABLE = 0x2;

const CHUNK_CPOS = 0x534F5043;
const CHUNK_CNML = 0x4C4D4E43;
const CHUNK_CINX = 0x584E4943;

const describeFile = fileDataID => requireApp('casc/listfile').getByIDOrUnknown(fileDataID);

const state = {
	registry: new ModelRegistry(),
	exportPlacements: true,
	incompleteFiles: new Set(), // Lower-case paths that exist but must be written again.
	failedDoodads: [],
	placedIDs: new Map(), // WMO placement file -> fileDataIDs of its rows.
	terrainChunks: null // Of the tile being exported; a process exports one at a time.
};

const configure = ({ registry = new ModelRegistry(), exportPlacements = true, incompleteFiles = [] }) => {
	state.registry = registry;
	state.exportPlacements = exportPlacements;
	state.incompleteFiles = new Set(incompleteFiles.map(file => file.toLowerCase()));
	state.failedDoodads = [];
	state.placedIDs.clear();
	state.terrainChunks = null;
};

/**
 * Doodads that were left out of WMOs exported since the last call.
 * @returns {Array<{fileDataID: number, fileName: string, error: string, wmoFile: string}>}
 */
const takeFailedDoodads = () => {
	const failed = state.failedDoodads;
	state.failedDoodads = [];
	return failed;
};

const wrap = (owner, ownerName, method, createWrapper) => {
	const original = owner?.[method];
	if (typeof original !== 'function')
		throw new Error(`${ownerName}.${method}() no longer exists; cli/src/hooks.js needs updating for this version of wow.export`);

	owner[method] = createWrapper(original);
};

/**
 * Export each model once per run. A failure is remembered too and repeated to every other user.
 */
const exportOnce = (original, getID = exporter => exporter.fileDataID) => async function (out, ...args) {
	const { registry } = state;
	const key = out.toLowerCase();

	const fileDataID = getID(this);
	const previous = await registry.claim(key, undefined, { fileDataID, fileName: describeFile(fileDataID) });
	if (previous !== null) {
		if (previous.error !== null)
			throw new Error(previous.error);

		return;
	}

	try {
		await original.call(this, out, ...args);
		await output.flush();
		registry.settle(key, null);
	} catch (e) {
		registry.settle(key, e.message);
		throw e;
	}
};

/**
 * Write the collision triangles of a WMO, from the groups its export has just loaded.
 */
const writeWMOCollision = async (wmo, out, { OBJWriter, ExportHelper, config }) => {
	const vertices = [];
	const normals = [];
	const indices = [];

	for (const group of wmo.groups) {
		if (!group || !(group.flags & WMO_GROUP_HAS_COLLISION) || !group.materialInfo?.length || !group.indices?.length || !group.vertices?.length)
			continue;

		// Element by element: spreading a large group into push() overflows the stack.
		const vertexOffset = vertices.length / 3;
		const hasNormals = group.normals?.length === group.vertices.length;
		for (let i = 0; i < group.vertices.length; i++) {
			vertices.push(group.vertices[i]);
			normals.push(hasNormals ? group.normals[i] : 0);
		}

		const triangleCount = Math.min(group.materialInfo.length, Math.floor(group.indices.length / 3));
		for (let triangle = 0; triangle < triangleCount; triangle++) {
			const { flags } = group.materialInfo[triangle];
			if ((flags & WMO_MOPY_NO_COLLISION) || !(flags & WMO_MOPY_COLLISION_FLAGS))
				continue;

			for (let corner = 0; corner < 3; corner++)
				indices.push(group.indices[triangle * 3 + corner] + vertexOffset);
		}
	}

	if (indices.length === 0)
		return;

	const collision = new OBJWriter(ExportHelper.replaceExtension(out, '.phys.obj'));
	collision.setVertArray(vertices);
	collision.setNormalArray(normals);
	collision.addMesh('Collision', indices);
	await collision.write(config.overwriteFiles);
};

/**
 * The LiquidType ID of a WMO group's liquid, as TrinityCore's vmap4_extractor (wmo.cpp) converts
 * it. Below 21, MOGP holds a basic type, and roots without flag 0x4 store it off by one; 15 there
 * means the type is in the tiles.
 */
const resolveLiquidType = (groupLiquid, rootFlags, groupFlags, tiles = []) => {
	const basic = id => id > 0 && id < 21
		? [groupFlags & WMO_GROUP_IS_OCEAN ? WMO_LIQUID_OCEAN : WMO_LIQUID_WATER, WMO_LIQUID_OCEAN, WMO_LIQUID_MAGMA, WMO_LIQUID_SLIME][(id - 1) & 3]
		: id;

	let type;
	if (rootFlags & WMO_ROOT_USES_LIQUID_TYPE_IDS)
		type = basic(groupLiquid);
	else
		type = groupLiquid === WMO_LIQUID_FROM_TILES ? 0 : basic(groupLiquid + 1);

	if (type === 0) {
		const tile = tiles.find(tile => (tile & WMO_TILE_TYPE_MASK) !== WMO_TILE_DRY);
		if (tile !== undefined)
			type = basic((tile & WMO_TILE_TYPE_MASK) + 1);
	}

	return type;
};

/**
 * Write the liquid of a WMO, from the groups its export has just loaded, in the WMO's native frame.
 */
const writeWMOLiquids = async (wmo, out, { JSONWriter, ExportHelper }) => {
	const groups = [];
	for (const [index, group] of wmo.groups.entries()) {
		const liquid = group?.liquid;
		if (!liquid?.tiles?.some(tile => (tile & WMO_TILE_TYPE_MASK) !== WMO_TILE_DRY))
			continue;

		groups.push({
			index,
			name: wmo.groupNames?.[group.nameOfs] ?? '',
			liquidType: resolveLiquidType(group.liquidType, wmo.flags, group.flags, liquid.tiles),
			groupLiquid: group.liquidType,
			corner: [...liquid.corner],
			tilesX: liquid.tileX,
			tilesY: liquid.tileY,
			heights: liquid.vertices.map(vertex => vertex.height),
			tiles: [...liquid.tiles]
		});
	}

	if (groups.length === 0)
		return;

	const json = new JSONWriter(ExportHelper.replaceExtension(out, '.liquid.json'));
	json.addProperty('fileDataID', wmo.fileDataID);
	json.addProperty('tileSize', WMO_LIQUID_TILE_SIZE);
	json.addProperty('groups', groups);
	await json.write();
};

/**
 * Write which chunks of a tile the client blocks with an invisible wall. A tile without any gets an
 * empty list, so that a missing file means the export did not look for them.
 */
const writeImpassableChunks = async (chunks, out, { JSONWriter, ExportHelper }) => {
	const impassable = chunks
		.filter(chunk => (chunk.flags & TERRAIN_CHUNK_IMPASSABLE) !== 0)
		.map(({ indexX, indexY }) => ({ indexX, indexY }))
		.sort((a, b) => a.indexY - b.indexY || a.indexX - b.indexX);

	const json = new JSONWriter(ExportHelper.replaceExtension(out, '.impassable.json'));
	json.addProperty('impassableChunks', impassable);
	await json.write();
};

/**
 * The fileDataIDs of every doodad a WMO export should have placed, as WMOExporter selects them.
 */
const getExpectedDoodads = (wmo, doodadSetMask, listfile) => {
	const expected = [];
	for (const [index, set] of (wmo.doodadSets ?? []).entries()) {
		if (!doodadSetMask?.[index]?.checked)
			continue;

		for (let i = 0; i < set.doodadCount; i++) {
			const doodad = wmo.doodads[set.firstInstanceIndex + i];
			const fileDataID = wmo.fileDataIDs
				? wmo.fileDataIDs[doodad.offset]
				: listfile.getByFilename(wmo.doodadNames[doodad.offset]) || 0;

			if (fileDataID > 0)
				expected.push(fileDataID);
		}
	}

	return expected;
};

/**
 * WMOExporter only logs doodads it could not export. Find them by comparing what was placed with
 * what should have been.
 */
const recordFailedDoodads = (wmo, doodadSetMask, placementFile, reasons, listfile) => {
	const placed = state.placedIDs.get(placementFile);
	state.placedIDs.delete(placementFile);

	// The file already existed and was kept.
	if (placed === undefined)
		return;

	const placedSet = new Set(placed);
	const missing = new Set(getExpectedDoodads(wmo, doodadSetMask, listfile).filter(id => !placedSet.has(id)));
	for (const fileDataID of missing) {
		state.failedDoodads.push({
			fileDataID,
			fileName: describeFile(fileDataID),
			error: reasons.get(fileDataID) ?? 'unknown error, see the log',
			wmoFile: placementFile
		});
	}
};

function parseM3Collision(chunkSize) {
	const { data } = this;
	const end = data.offset + chunkSize;

	while (data.offset < end) {
		const id = data.readUInt32LE();
		const size = data.readUInt32LE();
		const next = data.offset + size;

		if (id === CHUNK_CPOS || id === CHUNK_CNML) {
			if (size % 12 !== 0)
				throw new Error(`Invalid M3 ${this.fourCCToString(id)} chunk size ${size}`);

			// Swap to the axes the app uses for vertices.
			const source = data.readFloatLE(size / 4);
			const target = new Float32Array(source.length);
			for (let i = 0; i < source.length; i += 3) {
				target[i] = source[i];
				target[i + 1] = source[i + 2];
				target[i + 2] = source[i + 1] * -1;
			}

			this[id === CHUNK_CPOS ? 'collisionPositions' : 'collisionNormals'] = target;
		} else if (id === CHUNK_CINX) {
			if (size % 2 !== 0)
				throw new Error(`Invalid M3 CINX chunk size ${size}`);

			this.collisionIndices = data.readUInt16LE(size / 2);
		}

		data.seek(next);
	}
}

const writeM3Collision = async (m3, out, { OBJWriter, ExportHelper, config }) => {
	const { collisionPositions: positions, collisionNormals: normals, collisionIndices: indices } = m3;
	if (!positions?.length || !indices?.length)
		return;

	const collision = new OBJWriter(ExportHelper.replaceExtension(out, '.phys.obj'));
	collision.setVertArray(positions);
	collision.setNormalArray(normals?.length === positions.length ? normals : new Array(positions.length).fill(0));
	collision.addMesh('Collision', indices);
	await collision.write(config.overwriteFiles);
};

const install = () => {
	const core = requireApp('core');
	const generics = requireApp('generics');
	const listfile = requireApp('casc/listfile');
	const ExportHelper = requireApp('casc/export-helper');
	const OBJWriter = requireApp('3D/writers/OBJWriter');
	const CSVWriter = requireApp('3D/writers/CSVWriter');
	const JSONWriter = requireApp('3D/writers/JSONWriter');
	const M3Loader = requireApp('3D/loaders/M3Loader');
	const ADTLoader = requireApp('3D/loaders/ADTLoader');
	const ADTExporter = requireApp('3D/exporters/ADTExporter');
	const M2Exporter = requireApp('3D/exporters/M2Exporter');
	const M3Exporter = requireApp('3D/exporters/M3Exporter');
	const WMOExporter = requireApp('3D/exporters/WMOExporter');

	const tools = () => ({ OBJWriter, JSONWriter, ExportHelper, config: core.view.config });

	wrap(generics, 'generics', 'fileExists', original => async file =>
		!state.incompleteFiles.has(String(file).toLowerCase()) && original(file));

	wrap(CSVWriter.prototype, 'CSVWriter', 'write', original => function (...args) {
		if (TILE_PLACEMENT.test(this.out)) {
			if (!state.exportPlacements)
				return Promise.resolve();
		} else if (this.out.endsWith(PLACEMENT_SUFFIX)) {
			state.placedIDs.set(this.out, this.rows.map(row => row.FileDataID));
		}

		return original.apply(this, args);
	});

	// Some callers leave this argument out, which would overwrite files despite --skip-existing.
	wrap(JSONWriter.prototype, 'JSONWriter', 'write', original => function (overwrite = core.view.config.overwriteFiles) {
		return original.call(this, overwrite);
	});

	wrap(M3Loader.prototype, 'M3Loader', 'fourCCToString', original => original);
	wrap(M3Loader.prototype, 'M3Loader', 'parseChunk_M3CL', () => parseM3Collision);

	wrap(ADTLoader.prototype, 'ADTLoader', 'loadRoot', original => function (...args) {
		original.apply(this, args);
		state.terrainChunks = this.chunks;
	});

	wrap(ADTExporter.prototype, 'ADTExporter', 'export', original => async function (...args) {
		state.terrainChunks = null;
		try {
			const result = await original.apply(this, args);
			if (state.terrainChunks === null)
				throw new Error('ADTExporter no longer reads terrain with ADTLoader.loadRoot(); cli/src/hooks.js needs updating');

			await writeImpassableChunks(state.terrainChunks, result.path, tools());
			return result;
		} finally {
			state.terrainChunks = null;
		}
	});

	wrap(M2Exporter.prototype, 'M2Exporter', 'exportAsOBJ', original => exportOnce(original));

	wrap(M3Exporter.prototype, 'M3Exporter', 'exportAsOBJ', original => exportOnce(async function (out, exportCollision, ...args) {
		await original.call(this, out, exportCollision, ...args);
		if (exportCollision)
			await writeM3Collision(this.m3, out, tools());
	}));

	wrap(WMOExporter.prototype, 'WMOExporter', 'exportAsOBJ', original => exportOnce(async function (out, ...args) {
		const placementFile = ExportHelper.replaceExtension(out, PLACEMENT_SUFFIX);
		const reasons = new Map();
		const unsubscribe = log.subscribe(({ parameters: [format, fileDataID, , message] }) => {
			if (format === DOODAD_FAILURE_LOG)
				reasons.set(fileDataID, message);
		});

		try {
			await original.call(this, out, ...args);
		} finally {
			unsubscribe();
		}

		recordFailedDoodads(this.wmo, this.doodadSetMask, placementFile, reasons, listfile);

		if (core.view.config.modelsExportCollision)
			await writeWMOCollision(this.wmo, out, tools());

		if (core.view.config.mapsIncludeLiquid)
			await writeWMOLiquids(this.wmo, out, tools());
	}, exporter => exporter.wmo.fileDataID));
};

module.exports = { install, configure, takeFailedDoodads, resolveLiquidType };
