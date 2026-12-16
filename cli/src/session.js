// Opens a source and a build, and answers what is in it.
const fs = require('fs');
const path = require('path');
const util = require('util');
const log = require('./log');
const host = require('./host');
const resources = require('./resources');
const { UsageError } = require('./errors');

const { requireApp } = host;

const DAY = 24 * 60 * 60 * 1000;
const LISTFILE_INDEX = 'listfile-id-index.dat';
const LISTFILE_TIMEOUT = 8000;
const NEVER_REFRESH = 1e6; // Days

let core = null;
let casc = null;

/**
 * Report loading steps. Returns a function that stops it.
 * @param {function(string)} onStep
 */
const reportLoading = onStep => {
	core = host.start();
	const original = core.progressLoadingScreen;
	core.progressLoadingScreen = async text => {
		onStep(text);
		return original(text);
	};

	return () => core.progressLoadingScreen = original;
};

/**
 * Decide where the list of file names comes from. The app waits a full minute for its server and
 * deletes its existing copy if that fails, so check the server first.
 */
const chooseListfile = async () => {
	const { config } = core.view;
	const { CACHE } = requireApp('constants');
	const stat = fs.statSync(path.join(CACHE.DIR_LISTFILE, LISTFILE_INDEX), { throwIfNoEntry: false });
	if (stat && Date.now() - stat.mtimeMs < config.listfileCacheRefresh * DAY)
		return;

	try {
		const response = await fetch(util.format(config.listfileBinarySource, LISTFILE_INDEX), { method: 'HEAD', signal: AbortSignal.timeout(LISTFILE_TIMEOUT) });
		if (!response.ok)
			throw new Error(`HTTP ${response.status}`);
	} catch (e) {
		log.write('Checked the wow.export server for file names: %s', e.message);
		if (stat) {
			log.write('WARNING: The wow.export server is not available; using the existing list of file names');
			config.listfileCacheRefresh = NEVER_REFRESH;
		} else {
			log.write('WARNING: The wow.export server is not available; using the list of file names from GitHub');
			config.enableBinaryListfile = false;
		}
	}
};

const getRegions = () => {
	core = host.start();
	return requireApp('constants').PATCH.REGIONS;
};

/**
 * @param {{source: string, localPath?: string, region?: string}} options
 * @param {object[]} [builds] From getRawBuilds() of another process, instead of looking them up again.
 */
const openSource = async ({ source, localPath, region }, builds) => {
	core = host.start();
	const { PATCH, BUILD } = requireApp('constants');

	region = (region ?? PATCH.DEFAULT_REGION).toLowerCase();
	if (!PATCH.REGIONS.some(e => e.tag === region))
		throw new UsageError(`Unknown region: ${region}. Available: ${PATCH.REGIONS.map(e => e.tag).join(', ')}`);

	// Local installations also use this, to download files they are missing.
	core.view.selectedCDNRegion = { tag: region };

	if (source === 'local') {
		if (!localPath)
			throw new UsageError('--local-path is required with --source local');

		if (!fs.existsSync(path.join(localPath, BUILD.MANIFEST)))
			throw new UsageError(`Not a World of Warcraft installation (no ${BUILD.MANIFEST}): ${localPath}`);

		casc = new (requireApp('casc/casc-source-local'))(localPath);
	} else if (source === 'remote') {
		casc = new (requireApp('casc/casc-source-remote'))(region);
	} else {
		throw new UsageError(`Unknown source: ${source}. Available: local, remote`);
	}

	if (builds) {
		casc.builds = builds;
		if (source === 'remote')
			casc.host = region === 'cn' ? PATCH.HOST_CHINA : util.format(PATCH.HOST, region);

		return;
	}

	await casc.init();
	if (getBuilds().length === 0)
		throw new Error(`No builds found ${source === 'local' ? `in ${localPath}` : `for region ${region}`}`);
};

/**
 * @returns {Array<{index: number, product: string, version: string, label: string}>}
 */
const getBuilds = () => casc.getProductList().map(({ label, buildIndex }) => {
	const build = casc.builds[buildIndex];
	return {
		index: buildIndex,
		product: build.Product,
		version: build.Version || build.VersionsName,
		label
	};
});

const getRawBuilds = () => casc.builds;

/**
 * Whether the list of file names in use is the app's binary one. All processes must use the same.
 */
const usesBinaryListfile = () => {
	const { CACHE } = requireApp('constants');
	return core.view.config.enableBinaryListfile && fs.existsSync(path.join(CACHE.DIR_LISTFILE, LISTFILE_INDEX));
};

const listBuilds = builds => builds.map(e => `  ${e.product} ${e.version}  (${e.label})`).join('\n');

/**
 * Pick the one build the options describe.
 * @param {Array} builds
 * @param {{build?: string, product?: string, version?: string}} selector
 */
const selectBuild = (builds, { build, product, version }) => {
	const matchesVersion = e => !version || e.version === version || e.version.startsWith(version + '.');
	let matches = builds.filter(e => (!product || e.product === product.toLowerCase()) && matchesVersion(e));

	if (build) {
		const text = build.toLowerCase();
		const exact = matches.filter(e => e.label.toLowerCase() === text);
		matches = exact.length > 0 ? exact : matches.filter(e => e.label.toLowerCase().includes(text));
	}

	if (matches.length === 1)
		return matches[0];

	const wanted = [build, product, version].filter(Boolean).join(' ');
	if (matches.length === 0)
		throw new UsageError(`Build not found: ${wanted}. Available:\n${listBuilds(builds)}`);

	throw new UsageError(`${wanted ? `"${wanted}" matches several builds` : 'Several builds are available'}. Choose one with --product and --version:\n${listBuilds(matches)}`);
};

/**
 * @param {number} index
 * @param {object} [options]
 * @param {boolean} [options.useStored] The main process has prepared everything.
 * @param {boolean} [options.clean] Let the app delete cached builds that have not been used for a while.
 * @param {boolean} [options.useBinaryListfile] With useStored: usesBinaryListfile() of the main process.
 */
const loadBuild = async (index, { useStored = false, useBinaryListfile = true, clean = false } = {}) => {
	const { config } = core.view;
	await resources.load(config, useStored);
	await resources.apply(config);

	if (useStored) {
		config.listfileCacheRefresh = NEVER_REFRESH;
		config.enableBinaryListfile = useBinaryListfile;
	} else {
		await chooseListfile();
	}

	await casc.load(index);

	const listfile = requireApp('casc/listfile');
	if (!listfile.isLoaded())
		throw new Error('The list of file names could not be loaded; see the log');

	// File lists for the app's tabs; large and unused here.
	for (const key of ['listfileTextures', 'listfileSounds', 'listfileText', 'listfileFonts', 'listfileModels'])
		core.view[key] = [];

	if (clean)
		core.events.emit('casc-source-changed');
};

/**
 * Read the WDT of a map and list its terrain tiles.
 * @returns {Promise<number[]>}
 */
const readTiles = async map => {
	const { GAME: { MAP_SIZE } } = requireApp('constants');
	const listfile = requireApp('casc/listfile');
	const WDTLoader = requireApp('3D/loaders/WDTLoader');

	const wdt = new WDTLoader(await casc.getFile(map.wdtFileDataID, false, true));
	wdt.load();

	const prefix = map.wdtPath.replace(/\.wdt$/, '');
	const tiles = [];
	for (let index = 0; index < (wdt.tiles?.length ?? 0); index++) {
		if (!wdt.tiles[index])
			continue;

		const rootADT = wdt.entries
			? wdt.entries[index].rootADT
			: listfile.getByFilename(`${prefix}_${Math.floor(index / MAP_SIZE)}_${index % MAP_SIZE}.adt`);

		if (rootADT > 0)
			tiles.push(index);
	}

	return tiles;
};

/**
 * The terrain exporter looks the WDT up by name, which the list of file names may not know.
 */
const registerMap = ({ wdtPath, wdtFileDataID }) => {
	const listfile = requireApp('casc/listfile');
	if (!listfile.getByFilename(wdtPath))
		listfile.addEntry(wdtFileDataID, wdtPath);
};

/**
 * Every map in the build that has a WDT.
 * @returns {Promise<Array<{id: number, name: string, directory: string, wdtPath: string, wdtFileDataID: number}>>}
 */
const getMaps = async () => {
	const listfile = requireApp('casc/listfile');
	const rows = await requireApp('casc/db2').Map.getAllRows();
	const maps = [];

	for (const [id, row] of rows) {
		if (!row.Directory)
			continue;

		const directory = row.Directory.toLowerCase();
		const wdtPath = `world/maps/${directory}/${directory}.wdt`;
		const wdtFileDataID = row.WdtFileDataID || listfile.getByFilename(wdtPath);
		if (!wdtFileDataID || !casc.fileExists(wdtFileDataID))
			continue;

		const map = { id, name: row.MapName_lang || row.Directory, directory, wdtPath, wdtFileDataID };
		registerMap(map);
		maps.push(map);
	}

	return maps.sort((a, b) => a.id - b.id);
};

/**
 * Add the tiles of each map. A map that cannot be read gets an error instead.
 */
const addTiles = maps => Promise.all(maps.map(async map => {
	try {
		return { ...map, tiles: await readTiles(map) };
	} catch (e) {
		log.write('WARNING: Could not read map %s [%d]: %s', map.name, map.id, e.message);
		return { ...map, tiles: [], error: e.message };
	}
}));

/**
 * Find the maps that IDs, directory names or exact map names refer to.
 * @param {string[]} selectors
 */
const resolveMaps = async selectors => {
	const maps = await getMaps();
	const resolved = new Map();

	for (const selector of selectors) {
		const text = selector.toLowerCase();
		const matches = maps.filter(map => String(map.id) === text || map.directory === text || map.name.toLowerCase() === text);

		if (matches.length === 0)
			throw new UsageError(`Map not found: ${selector}. Run "wow.export-cli maps" to list them.`);

		if (matches.length > 1)
			throw new UsageError(`Several maps are called "${selector}". Use an ID: ${matches.map(e => `${e.id} (${e.directory})`).join(', ')}`);

		resolved.set(matches[0].id, matches[0]);
	}

	const withTiles = await addTiles([...resolved.values()]);
	for (const map of withTiles) {
		if (map.error)
			throw new Error(`Could not read map ${map.name}: ${map.error}`);

		if (map.tiles.length === 0)
			throw new UsageError(`Map has no terrain tiles: ${map.name} [${map.id}]`);
	}

	return withTiles;
};

/**
 * Names of the tables in the build.
 * @returns {string[]}
 */
const getTables = () => {
	const manifest = requireApp('casc/dbd-manifest');
	return manifest.getAllTableNames().filter(name => casc.rootEntries.has(manifest.getByTableName(name)));
};

const resolveTables = names => {
	const available = new Map(getTables().map(name => [name.toLowerCase(), name]));
	return [...new Set(names.map(name => {
		const table = available.get(name.toLowerCase().replace(/\.db2$/, ''));
		if (!table)
			throw new UsageError(`Table not found: ${name}. Run "wow.export-cli tables" to list them.`);

		return table;
	}))];
};

/**
 * Languages whose text is installed, from a build's tags, such as "Windows enUS speech?:Windows enUS text?".
 */
const parseInstalledLocales = (tags = '') => [...tags.matchAll(/\b([a-z]{2}[A-Z]{2}) text\b/g)].map(([, locale]) => locale);

/**
 * Languages that the tables of the loaded build come in. Files of those that are not installed
 * are downloaded, also with a local installation.
 * @param {{index: number}} build
 * @returns {Array<{locale: string, installed: boolean}>}
 */
const getLocales = build => {
	const { flags } = requireApp('casc/locale-flags');
	const manifest = requireApp('casc/dbd-manifest');
	const files = getTables().map(name => manifest.getByTableName(name));
	const installed = parseInstalledLocales(casc.builds[build.index].Tags);

	const previousLocale = casc.locale;
	try {
		return Object.keys(flags).filter(locale => {
			casc.locale = flags[locale];
			return files.some(file => casc.fileExists(file));
		}).map(locale => ({ locale, installed: installed.includes(locale) }));
	} finally {
		casc.locale = previousLocale;
	}
};

/**
 * @param {string[]} names Locale codes, or "all".
 */
const resolveLocales = names => {
	const available = Object.keys(requireApp('casc/locale-flags').flags);
	if (names.length === 1 && names[0].toLowerCase() === 'all')
		return available;

	return [...new Set(names.map(name => {
		const locale = available.find(e => e.toLowerCase() === name.toLowerCase());
		if (!locale)
			throw new UsageError(`Unknown locale: ${name}. Available: ${available.join(', ')}, all`);

		return locale;
	}))];
};

/**
 * The folder exports of a build go to: <root>/<product>/<version>.
 */
const getOutputDirectory = (root, build) => {
	for (const segment of [build.product, build.version]) {
		if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(segment) || segment.endsWith('.'))
			throw new Error(`Build has a name that cannot be used as a folder: ${segment}`);
	}

	return path.join(path.resolve(root), build.product, build.version);
};

module.exports = {
	openSource,
	getRegions,
	getBuilds,
	getRawBuilds,
	usesBinaryListfile,
	selectBuild,
	loadBuild,
	reportLoading,
	getMaps,
	registerMap,
	addTiles,
	resolveMaps,
	getTables,
	resolveTables,
	parseInstalledLocales,
	getLocales,
	resolveLocales,
	getOutputDirectory
};
