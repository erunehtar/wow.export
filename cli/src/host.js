// Stands in for NW.js so the app's modules run in plain Node. Call start() before loading
// anything from src/js; use requireApp() to load it.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { REPO_ROOT, SOURCE_DIR, DATA_DIR, CACHE_DIR } = require('./paths');

const MMAP_BINARY = path.join(REPO_ROOT, 'node_addons', 'mmap', 'build', 'Release', 'mmap.node');

const requireApp = name => require(path.join(SOURCE_DIR, name));

const replaceModule = (name, exports) => {
	const file = require.resolve(path.join(SOURCE_DIR, name));
	const module = new Module(file);
	module.filename = file;
	module.loaded = true;
	module.exports = exports;
	require.cache[file] = module;
};

/**
 * The addon's "data" returns a new buffer over the whole file each time it is read, which the app
 * does for every file name it looks up. V8 counts each as newly used memory and keeps collecting
 * garbage. One buffer per mapping will do.
 */
const reuseMappedData = MmapObject => class extends MmapObject {
	#data = null;

	get data() {
		return this.#data ??= super.data;
	}

	mapFile(...args) {
		this.#data = null;
		return super.mapFile(...args);
	}

	mapAnonymous(...args) {
		this.#data = null;
		return super.mapAnonymous(...args);
	}

	unmap() {
		this.#data = null;
		return super.unmap();
	}
};

let mmap = null;

const redirectNativeModules = () => {
	const expected = path.join(REPO_ROOT, 'mmap.node');
	const resolveFilename = Module._resolveFilename;
	const load = Module._load;

	// The app ships mmap.node next to its executable.
	Module._resolveFilename = function (request, ...args) {
		if (request !== expected)
			return resolveFilename.call(this, request, ...args);

		if (!fs.existsSync(MMAP_BINARY))
			throw new Error(`The mmap addon is not built: ${MMAP_BINARY} is missing. See cli/README.md.`);

		return MMAP_BINARY;
	};

	// webp-wasm is only used to write textures, which the CLI never does.
	Module._load = function (request, ...args) {
		if (request === 'webp-wasm')
			return {};

		if (request === expected)
			return mmap ??= { MmapObject: reuseMappedData(load.call(this, request, ...args).MmapObject) };

		return load.call(this, request, ...args);
	};
};

let core = null;

/**
 * Prepare the app's modules. Safe to call more than once.
 * @returns {object} The app's core module, with an initialized view.
 */
const start = () => {
	if (core !== null)
		return core;

	const { version } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

	global.nw = {
		__dirname: REPO_ROOT,
		App: { dataPath: DATA_DIR, manifest: { version, flavour: 'cli' }, argv: [] },
		Shell: { openItem: () => {} }
	};
	global.BUILD_RELEASE = true;
	global.requestAnimationFrame = callback => setImmediate(callback);

	redirectNativeModules();

	// constants.js takes the install folder from the executable's location. Put the real path back
	// right after, since worker processes are started with it.
	const { execPath } = process;
	process.execPath = path.join(REPO_ROOT, 'wow.export');
	let constants;
	try {
		constants = requireApp('constants');
	} finally {
		process.execPath = execPath;
	}

	for (const dir of ['DIR', 'DIR_BUILDS', 'DIR_INDEXES', 'DIR_DATA', 'DIR_DBD', 'DIR_LISTFILE']) {
		if (!constants.CACHE[dir]?.startsWith(CACHE_DIR))
			throw new Error(`The app's cache folder ${dir} is not where the CLI expects it`);

		fs.mkdirSync(constants.CACHE[dir], { recursive: true });
	}

	replaceModule('log', require('./log'));
	replaceModule('file-writer', require('./output').createTrackedFileWriter(requireApp('file-writer')));

	core = requireApp('core');
	core.view = core.makeNewView();
	// Settings never change during a run, so only the initial call of a watcher matters.
	core.view.$watch = (key, callback, options) => {
		if (options?.immediate)
			callback(key.split('.').reduce((value, part) => value?.[part], core.view));

		return () => {};
	};
	core.view.config = require('./config').createConfig();
	core.view.selectedCDNRegion = { tag: constants.PATCH.DEFAULT_REGION };

	require('./cache').install();
	require('./hooks').install();

	return core;
};

module.exports = { start, requireApp };
