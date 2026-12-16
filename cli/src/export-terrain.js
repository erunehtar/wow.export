// Exports terrain tiles with their liquids, placements and models.
const path = require('path');
const fs = require('fs');
const log = require('./log');
const hooks = require('./hooks');
const output = require('./output');
const { requireApp } = require('./host');

// CLI option -> the setting it controls. Placements are handled by hooks.js.
const TERRAIN_OPTIONS = {
	wmo: 'mapsIncludeWMO',
	wmoSets: 'mapsIncludeWMOSets',
	m2: 'mapsIncludeM2',
	collision: 'modelsExportCollision',
	liquids: 'mapsIncludeLiquid',
	foliage: 'mapsIncludeFoliage',
	holes: 'mapsIncludeHoles'
};

const TERRAIN_DEFAULTS = {
	wmo: true,
	wmoSets: true,
	m2: true,
	collision: true,
	liquids: true,
	placements: true,
	foliage: false,
	holes: true
};

/**
 * @param {{outDir: string, overwrite: boolean, terrain: object}} options
 */
const applyOptions = ({ outDir, overwrite, terrain }) => {
	const { config } = requireApp('core').view;
	config.exportDirectory = outDir;
	config.overwriteFiles = overwrite;

	for (const [option, key] of Object.entries(TERRAIN_OPTIONS))
		config[key] = terrain[option];
};

const getTileID = tileIndex => {
	const { MAP_SIZE } = requireApp('constants').GAME;
	return `${Math.floor(tileIndex / MAP_SIZE)}_${tileIndex % MAP_SIZE}`;
};

const getMapDirectory = map => {
	const ExportHelper = requireApp('casc/export-helper');
	return ExportHelper.getExportPath(path.join('maps', map.directory));
};

/**
 * The file listing what is placed on a tile. The exporter writes it after the tile's models.
 */
const getPlacementFile = (map, tileIndex) =>
	path.join(getMapDirectory(map), `adt_${getTileID(tileIndex)}_ModelPlacementInformation.csv`);

/**
 * What the app's exporters need of an ExportHelper: somewhere to report progress to.
 */
class TileProgress {
	constructor(onChange) {
		this.onChange = onChange;
		this.clearCurrentTask();
	}

	// Cancelling stops after the current tiles, never halfway through one.
	isCancelled() { return false; }

	setCurrentTaskName(name) {
		this.name = name?.replace(/^Tile \d+_\d+,? /, '') ?? null;
		this.#report();
	}

	setCurrentTaskMax(max) {
		this.max = max;
	}

	setCurrentTaskValue(value) {
		this.value = value;
		this.#report();
	}

	clearCurrentTask() {
		this.name = null;
		this.max = -1;
		this.value = -1;
	}

	#report() {
		const count = this.value >= 0 && this.max > 0 ? ` ${this.value + 1}/${this.max}` : '';
		this.onChange(this.name === null ? '' : this.name + count);
	}
}

/**
 * Why something failed, in words that make sense without knowing the app's code.
 */
const explainError = message => {
	const key = message.match(/Missing decryption key (\w+)/)?.[1];
	return key ? `encrypted, and its key is not public yet (${key.toUpperCase()})` : message;
};

const describeModel = ({ fileDataID, fileName, error }) => ({
	fileDataID,
	fileName: fileName ?? `unknown/${fileDataID}`,
	error: explainError(error?.message ?? String(error))
});

/**
 * Export one tile. Failures are returned, not thrown.
 * @param {object} map
 * @param {number} tileIndex
 * @param {function(string)} onStatus
 * @returns {Promise<{error: string|null, failedObjects: object[], failedDoodads: object[]}>}
 */
const exportTile = async (map, tileIndex, onStatus) => {
	const ADTExporter = requireApp('3D/exporters/ADTExporter');
	const result = { error: null, failedObjects: [], failedDoodads: [] };

	try {
		const dir = getMapDirectory(map);
		await fs.promises.mkdir(dir, { recursive: true });

		// Quality 0: no textures.
		const exporter = new ADTExporter(map.id, map.directory, tileIndex);
		const { failedObjects } = await exporter.export(dir, 0, undefined, new TileProgress(onStatus));
		result.failedObjects = failedObjects.map(describeModel);
	} catch (e) {
		log.write('Failed to export tile %s of %s: %s', getTileID(tileIndex), map.name, e.stack);
		result.error = explainError(e.message);
	}

	try {
		await output.flush();
	} catch (e) {
		result.error ??= e.message;
	}

	result.failedDoodads = hooks.takeFailedDoodads().map(doodad => ({ ...doodad, error: explainError(doodad.error) }));
	return result;
};

const clearCache = () => requireApp('3D/exporters/ADTExporter').clearCache();

module.exports = { explainError, applyOptions, exportTile, clearCache, getTileID, getPlacementFile, TERRAIN_DEFAULTS, TERRAIN_OPTIONS };
