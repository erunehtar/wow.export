// Every setting the app's engine reads, so neither the app's saved settings nor changes to its
// defaults affect the CLI. test/config.test.js fails if the engine starts reading a new one.
const fs = require('fs');
const path = require('path');
const { REPO_ROOT } = require('./paths');

// Service settings taken from the repo's src/default_config.jsonc: URLs and cache lifetimes.
const SERVICE_KEYS = [
	'enableBinaryListfile',
	'listfileBinarySource',
	'listfileURL',
	'listfileFallbackURL',
	'listfileCacheRefresh',
	'dbdURL',
	'dbdFallbackURL',
	'dbdFilenameURL',
	'dbdFilenameFallbackURL',
	'tactKeysURL',
	'tactKeysFallbackURL',
	'cdnFallbackHosts',
	'cacheExpiry'
];

const EXPORT_CONFIG = {
	cascLocale: 2, // enUS
	listfileSortByID: true,

	exportDirectory: '',
	overwriteFiles: true,
	pathFormat: 'win32',
	removePathSpaces: true,
	enableSharedChildren: true,
	enableSharedTextures: true,
	enableAbsoluteCSVPaths: false,
	enableAbsoluteMTLPaths: false,
	enableAbsoluteGLTFPaths: false,

	exportMapFormat: 'OBJ',
	splitLargeTerrainBakes: false,
	splitAlphaMaps: false,
	mapsIncludeWMO: true,
	mapsIncludeWMOSets: true,
	mapsIncludeM2: true,
	mapsIncludeFoliage: false,
	mapsIncludeLiquid: true,
	mapsIncludeGameObjects: false,
	mapsIncludeHoles: true,

	exportM2Meta: true,
	exportM2Bones: false,
	exportWMOMeta: true,
	exportFoliageMeta: false,
	modelsExportCollision: true,
	modelsExportTextures: false,
	modelsExportAlpha: false,
	modelsExportUV2: false,
	modelsExportSkin: false,
	modelsExportSkel: false,
	modelsExportBone: false,
	modelsExportAnim: false,
	modelsExportAnimations: false,
	modelsExportWithBonePrefix: false,
	modelsExportWMOGroups: false,
	modelsShowM2: true,
	modelsShowM3: true,
	modelsShowWMO: true
};

const loadServiceConfig = () => {
	const file = path.join(REPO_ROOT, 'src', 'default_config.jsonc');
	const raw = fs.readFileSync(file, 'utf8');
	const defaults = JSON.parse(raw.split(/\r?\n/).filter(line => !line.startsWith('//')).join('\n'));

	const config = {};
	for (const key of SERVICE_KEYS) {
		if (defaults[key] === undefined)
			throw new Error(`${file} no longer defines "${key}", which the CLI needs`);

		config[key] = defaults[key];
	}

	return config;
};

const createConfig = () => ({ ...loadServiceConfig(), ...EXPORT_CONFIG });

module.exports = { createConfig, SERVICE_KEYS, EXPORT_CONFIG };
