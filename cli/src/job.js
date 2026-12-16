// Runs an export from start to finish. Commands and interactive mode both end up here.
const fs = require('fs');
const path = require('path');
const log = require('./log');
const cache = require('./cache');
const hooks = require('./hooks');
const output = require('./output');
const session = require('./session');
const terrain = require('./export-terrain');
const incomplete = require('./incomplete');
const { deleteOldFiles } = require('./cleanup');
const { exportTable } = require('./export-tables');
const { pluralize, formatDuration, formatSize } = require('./ui');
const { UsageError, EXIT } = require('./errors');
const { WorkerPool, getDefaultJobs } = require('./pool');

/**
 * @typedef {object} ExportOptions
 * @property {'local'|'remote'} source
 * @property {string} [localPath]
 * @property {string} [region]
 * @property {string} [build]
 * @property {string} [product]
 * @property {string} [version]
 * @property {string[]} tables
 * @property {string[]} locales
 * @property {'csv'|'lua'} format
 * @property {string[]} maps
 * @property {string[]} [tiles] Only these tiles, as in their file names. Needs exactly one map.
 * @property {object} terrain See TERRAIN_DEFAULTS.
 * @property {string} out
 * @property {boolean} skipExisting
 * @property {boolean} clean Delete logs and downloads that have not been used for a while.
 * @property {number} [jobs] Default: depends on the computer; see pool.js.
 */

const createSummary = () => ({
	product: null,
	version: null,
	outDir: null,
	cancelled: false,
	tables: { total: 0, exported: 0, skipped: 0, missing: [], failed: [], encrypted: [] },
	tiles: { total: 0, exported: 0, failed: [] },
	failedModels: [],
	cleaned: { files: 0, bytes: 0 },
	durationMs: 0,
	logFile: log.file
});

/**
 * Collects failed models; one model can fail on many tiles.
 */
class ModelFailures {
	#models = new Map();

	add({ fileDataID, fileName, error }, usedBy) {
		const key = fileDataID ?? fileName;
		const model = this.#models.get(key) ?? { fileDataID, fileName, error, usedBy: new Set() };
		model.usedBy.add(usedBy);
		this.#models.set(key, model);
		return model.usedBy.size === 1;
	}

	toJSON() {
		return [...this.#models.values()].map(model => ({ ...model, usedBy: [...model.usedBy] }));
	}
}

const exportTables = async (options, { tables, locales, buildLabel, outDir }, { ui, summary, interrupt: { signal } }) => {
	const single = locales.length === 1;
	for (const table of tables) {
		for (const locale of locales) {
			if (signal.aborted)
				return;

			const name = `${table} (${locale})`;
			ui.setActivity('main', `table ${name}`);

			try {
				const { status, reason, encrypted } = await exportTable(table, locale, { outDir, format: options.format, buildLabel });
				if (encrypted?.rows > 0)
					summary.tables.encrypted.push({ table, locale, ...encrypted });

				if (status === 'exported') {
					summary.tables.exported++;
				} else if (status === 'skipped') {
					summary.tables.skipped++;
				} else {
					summary.tables.missing.push({ table, locale, reason });
					// Expected when trying every locale, worth a warning when one was asked for.
					ui.message(single ? 'warning' : 'detail', `Table ${name} not exported: ${reason}`);
				}

				ui.finishTask(name, false);
			} catch (e) {
				log.write('Failed to export table %s: %s', name, e.stack);
				summary.tables.failed.push({ table, locale, error: e.message });
				ui.error(`Table ${name}: ${e.message}`);
				ui.finishTask(name, true);
			}
		}
	}
};

/**
 * Export tiles one after the other in this process.
 */
const runInProcess = async (tiles, { onStatus, onResult, signal }) => {
	for (const tile of tiles) {
		if (signal.aborted)
			return;

		onStatus(0, tile, '');
		const result = await terrain.exportTile(tile.map, tile.index, text => onStatus(0, tile, text));
		await onResult(0, tile, result);
	}
};

const exportTerrain = async (options, { tiles, maps, outDir, build }, { ui, summary, interrupt }) => {
	const failures = new ModelFailures();

	const onStatus = (slot, tile, text) => ui.setActivity(slot, `${tile.name}  ${text}`);

	const onResult = async (slot, tile, result) => {
		ui.setActivity(slot, null);

		for (const model of [...result.failedObjects, ...result.failedDoodads, ...result.failedModels ?? []]) {
			if (failures.add(model, tile.name))
				ui.error(`Model ${model.fileName} [${model.fileDataID}]: ${model.error}`);
		}

		const failed = result.error !== null || result.failedObjects.length > 0;
		if (failed) {
			const error = result.error ?? `${pluralize(result.failedObjects.length, 'model')} could not be exported and placed`;
			summary.tiles.failed.push({ map: tile.map.directory, tile: tile.id, error });
			ui.error(`Tile ${tile.name}: ${error}`);
		} else {
			summary.tiles.exported++;
		}

		await incomplete.update(terrain.getPlacementFile(tile.map, tile.index), result);
		ui.finishTask(tile.name, failed);
	};

	const { signal } = interrupt;
	const exportOptions = { outDir, overwrite: !options.skipExisting, terrain: options.terrain };
	const hookOptions = {
		exportPlacements: options.terrain.placements,
		incompleteFiles: options.skipExisting ? incomplete.getFiles() : []
	};

	const jobs = Math.min(options.jobs ?? getDefaultJobs(tiles.length), tiles.length);
	try {
		if (jobs === 1) {
			terrain.applyOptions(exportOptions);
			hooks.configure(hookOptions);
			await runInProcess(tiles, { onStatus, onResult, signal });
			return;
		}

		// Workers read what this process has downloaded.
		await cache.flush();
		log.flush();
		ui.setActivity('main', `starting ${jobs} workers`);

		const pool = new WorkerPool(tiles, {
			jobs,
			outDir,
			signal,
			onStatus: (slot, tile, text) => {
				ui.setActivity('main', null);
				onStatus(slot, tile, text);
			},
			onResult,
			onLog: entry => ui.showLogEntry(entry),
			setup: {
				logFile: log.file,
				verbose: ui.verbose,
				source: { source: options.source, localPath: options.localPath, region: options.region },
				builds: session.getRawBuilds(),
				buildIndex: build.index,
				useBinaryListfile: session.usesBinaryListfile(),
				maps,
				export: exportOptions,
				hooks: hookOptions
			}
		});

		interrupt.onQuit(() => pool.kill());
		await pool.run();
	} finally {
		terrain.clearCache();
		summary.failedModels = failures.toJSON();
	}
};

/**
 * @param {Array} maps
 * @param {string[]} selected Tile IDs, or empty for all.
 */
const listTiles = (maps, selected = []) => {
	const tiles = maps.flatMap(map => map.tiles.map(index => {
		const id = terrain.getTileID(index);
		return { map, index, id, name: `${map.name} ${id}` };
	}));

	if (selected.length === 0)
		return tiles;

	if (maps.length !== 1)
		throw new UsageError('--tiles needs exactly one map');

	const missing = selected.filter(id => !tiles.some(tile => tile.id === id));
	if (missing.length > 0)
		throw new UsageError(`${maps[0].name} has no tile ${missing.join(', ')}`);

	return tiles.filter(tile => selected.includes(tile.id));
};

/**
 * First Ctrl+C: stop after the work in progress. Second: quit at once.
 */
const handleInterrupt = ui => {
	const controller = new AbortController();
	const quitHandlers = [];
	let working = false;

	const onInterrupt = () => {
		if (!working || controller.signal.aborted) {
			for (const handler of quitHandlers)
				handler();

			ui.close();
			log.close();
			process.exit(EXIT.CANCELLED);
		}

		controller.abort();
		ui.setStopping();
		ui.warn('Stopping after the work in progress. Press Ctrl+C again to quit now.');
	};

	process.on('SIGINT', onInterrupt);
	return {
		signal: controller.signal,
		onQuit: handler => quitHandlers.push(handler),
		startWork: () => working = true,
		release: () => process.off('SIGINT', onInterrupt)
	};
};

/**
 * @param {ExportOptions} options
 * @param {import('./ui').ConsoleUI} ui
 * @returns {Promise<object>} Summary; see createSummary().
 */
const runExport = async (options, ui) => {
	if (options.tables.length === 0 && options.maps.length === 0)
		throw new UsageError('Nothing to export. Use --maps and/or --tables.');

	const started = Date.now();
	const summary = createSummary();
	let outDir = null;

	const interrupt = handleInterrupt(ui);
	interrupt.onQuit(() => outDir && output.removeTempFiles(outDir));
	const stopReporting = session.reportLoading(text => ui.setPhase(text));

	try {
		ui.setPhase('Looking up builds');
		await session.openSource(options);
		const build = session.selectBuild(session.getBuilds(), options);
		outDir = session.getOutputDirectory(options.out, build);
		Object.assign(summary, { product: build.product, version: build.version, outDir });

		ui.info(`${build.label} -> ${outDir}`);
		await session.loadBuild(build.index, { clean: options.clean });

		const locales = session.resolveLocales(options.locales);
		const tables = session.resolveTables(options.tables);
		ui.setPhase('Reading maps');
		const maps = options.maps.length > 0 ? await session.resolveMaps(options.maps) : [];

		const tiles = listTiles(maps, options.tiles);

		fs.mkdirSync(outDir, { recursive: true });
		output.useExportDirectory(outDir);
		terrain.applyOptions({ outDir, overwrite: !options.skipExisting, terrain: options.terrain });

		summary.tables.total = tables.length * locales.length;
		summary.tiles.total = tiles.length;

		const work = [
			tiles.length > 0 && `${pluralize(tiles.length, 'tile')} of ${maps.map(e => e.name).join(', ')}`,
			tables.length > 0 && pluralize(summary.tables.total, 'table file')
		].filter(Boolean);
		ui.info(`Exporting ${work.join(' and ')}`);

		interrupt.startWork();
		ui.startTasks(summary.tables.total + summary.tiles.total, tiles.length === 0 ? 'tables' : tables.length === 0 ? 'tiles' : 'items');

		const context = { ui, summary, interrupt };
		await exportTables(options, { tables, locales, buildLabel: build.label, outDir }, context);
		if (tiles.length > 0 && !interrupt.signal.aborted)
			await exportTerrain(options, { tiles, maps, outDir, build }, context);

		await cache.flush();

		// Last, so that everything this export has used counts as recent.
		if (options.clean && !interrupt.signal.aborted)
			summary.cleaned = await deleteOldFiles();
	} finally {
		stopReporting();
		interrupt.release();
		ui.endTasks();
		if (outDir !== null)
			output.removeTempFiles(outDir);
	}

	summary.cancelled = interrupt.signal.aborted;
	summary.durationMs = Date.now() - started;
	return summary;
};

const getExitCode = summary => {
	if (summary.cancelled)
		return EXIT.CANCELLED;

	const failures = summary.tables.failed.length + summary.tiles.failed.length + summary.failedModels.length;
	return failures > 0 ? EXIT.FAILURE : EXIT.SUCCESS;
};

const MAX_LISTED = 20;

const printSummary = (summary, ui) => {
	const { tables, tiles, failedModels } = summary;

	const printList = (title, items) => {
		ui.error(`${title}:`);
		for (const item of items.slice(0, MAX_LISTED))
			ui.error(`  ${item}`);

		if (items.length > MAX_LISTED)
			ui.error(`  ... and ${items.length - MAX_LISTED} more, see the log`);

		for (const item of items.slice(MAX_LISTED))
			log.append('error', `  ${item}`);
	};

	if (tiles.failed.length > 0)
		printList(`Failed tiles (${tiles.failed.length})`, tiles.failed.map(e => `${e.map} ${e.tile}: ${e.error}`));

	if (failedModels.length > 0)
		printList(`Failed models (${failedModels.length})`, failedModels.map(e => `${e.fileName} [${e.fileDataID}]: ${e.error}`));

	if (tables.failed.length > 0)
		printList(`Failed tables (${tables.failed.length})`, tables.failed.map(e => `${e.table} (${e.locale}): ${e.error}`));

	// Not a failure: nobody can read these rows, and the rest of the table is complete.
	if (tables.encrypted.length > 0) {
		ui.warn('Some table rows are encrypted and their keys are not public yet, so they are missing. Export again later to get them:');
		for (const { table, locale, rows, keys } of tables.encrypted.slice(0, MAX_LISTED))
			ui.warn(`  ${table} (${locale}): ${pluralize(rows, 'row')}, ${keys.length === 1 ? 'key' : 'keys'} ${keys.join(', ')}`);

		if (tables.encrypted.length > MAX_LISTED)
			ui.warn(`  ... and ${tables.encrypted.length - MAX_LISTED} more, see the log`);

		for (const { table, locale, rows, keys } of tables.encrypted.slice(MAX_LISTED))
			log.append('warning', `  ${table} (${locale}): ${pluralize(rows, 'row')}, keys ${keys.join(', ')}`);
	}

	const parts = [];
	if (tiles.total > 0)
		parts.push(`${tiles.exported} of ${pluralize(tiles.total, 'tile')}`);

	if (tables.total > 0) {
		const notes = [
			tables.skipped > 0 && `${tables.skipped} skipped`,
			tables.missing.length > 0 && `${tables.missing.length} not available`
		].filter(Boolean);
		parts.push(`${tables.exported} of ${pluralize(tables.total, 'table file')}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`);
	}

	if (summary.cleaned?.files > 0)
		ui.info(`Cleaned up ${pluralize(summary.cleaned.files, 'old file')} (${formatSize(summary.cleaned.bytes)})`);

	const exitCode = getExitCode(summary);
	const outcome = { [EXIT.SUCCESS]: 'Done', [EXIT.FAILURE]: 'Finished with failures', [EXIT.CANCELLED]: 'Cancelled' }[exitCode];
	const level = { [EXIT.SUCCESS]: 'success', [EXIT.FAILURE]: 'error', [EXIT.CANCELLED]: 'warning' }[exitCode];
	ui.message(level, `${outcome}: exported ${parts.join(' and ')} in ${formatDuration(summary.durationMs)}`);
	ui.info(`Files: ${summary.outDir}`);
	ui.info(`Log: ${summary.logFile}`);
};

module.exports = { runExport, getExitCode, printSummary };
