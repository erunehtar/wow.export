// Command line flags, and their translation into the options of an export.
const { parseArgs } = require('util');
const { UsageError } = require('./errors');
const { TERRAIN_DEFAULTS } = require('./export-terrain');
const { FORMATS } = require('./export-tables');

// Flags that switch parts of a terrain export on or off; each also has a --no- form.
const TERRAIN_FLAGS = {
	wmo: 'export-wmo',
	wmoSets: 'export-wmo-sets',
	m2: 'export-m2',
	collision: 'export-collision',
	liquids: 'export-liquids',
	placements: 'export-placements',
	foliage: 'export-foliage',
	holes: 'include-holes'
};

const GENERAL_FLAGS = {
	help: { type: 'boolean', short: 'h' },
	json: { type: 'boolean' },
	verbose: { type: 'boolean' },
	quiet: { type: 'boolean' },
	color: { type: 'boolean' }
};

const SOURCE_FLAGS = {
	source: { type: 'string' },
	'local-path': { type: 'string' },
	region: { type: 'string' }
};

const BUILD_FLAGS = {
	build: { type: 'string' },
	product: { type: 'string' },
	version: { type: 'string' }
};

const EXPORT_FLAGS = {
	map: { type: 'string', multiple: true },
	maps: { type: 'string', multiple: true },
	table: { type: 'string', multiple: true },
	tables: { type: 'string', multiple: true },
	tiles: { type: 'string', multiple: true },
	locale: { type: 'string', multiple: true },
	format: { type: 'string' },
	out: { type: 'string' },
	'skip-existing': { type: 'boolean' },
	jobs: { type: 'string' },
	clean: { type: 'boolean' },
	...Object.fromEntries(Object.values(TERRAIN_FLAGS).map(flag => [flag, { type: 'boolean' }]))
};

// Used by interactive mode only, so not listed to the user.
const INTERNAL_COMMANDS = ['contents'];

const COMMANDS = {
	builds: { ...GENERAL_FLAGS, ...SOURCE_FLAGS },
	maps: { ...GENERAL_FLAGS, ...SOURCE_FLAGS, ...BUILD_FLAGS },
	tables: { ...GENERAL_FLAGS, ...SOURCE_FLAGS, ...BUILD_FLAGS },
	contents: { ...GENERAL_FLAGS, ...SOURCE_FLAGS, ...BUILD_FLAGS },
	export: { ...GENERAL_FLAGS, ...SOURCE_FLAGS, ...BUILD_FLAGS, ...EXPORT_FLAGS },
	cache: GENERAL_FLAGS
};

// Only these have a --no- form.
const NEGATABLE = new Set(['color', 'clean', ...Object.values(TERRAIN_FLAGS)]);

const parse = (args, options) => {
	let parsed;
	try {
		parsed = parseArgs({ args, options, allowNegative: true, allowPositionals: true, tokens: true });
	} catch (e) {
		// Node adds advice about positional arguments that does not apply here.
		throw new UsageError(e.message.split(/\. To specify|\n/)[0]);
	}

	for (const token of parsed.tokens) {
		if (token.kind === 'option' && token.rawName.startsWith('--no-') && !NEGATABLE.has(token.name))
			throw new UsageError(`Unknown option '${token.rawName}'`);
	}

	return parsed;
};

const splitList = (...values) => values.flat()
	.filter(value => value !== undefined)
	.flatMap(value => value.split(','))
	.map(value => value.trim())
	.filter(value => value.length > 0);

const toSourceOptions = values => {
	if (values.source === undefined && values['local-path'] !== undefined)
		throw new UsageError('--local-path needs --source local');

	return {
		source: values.source ?? 'remote',
		localPath: values['local-path'],
		region: values.region,
		build: values.build,
		product: values.product,
		version: values.version
	};
};

const parseJobs = value => {
	if (value === undefined)
		return undefined;

	const jobs = Number(value);
	if (!Number.isInteger(jobs) || jobs < 1 || jobs > 64)
		throw new UsageError(`--jobs must be a number from 1 to 64, not "${value}"`);

	return jobs;
};

/**
 * @returns {import('./job').ExportOptions}
 */
const toExportOptions = values => {
	const format = (values.format ?? 'csv').toLowerCase();
	if (!FORMATS.includes(format))
		throw new UsageError(`Unknown format: ${values.format}. Available: ${FORMATS.join(', ')}`);

	if (!values.out)
		throw new UsageError('--out is required');

	const locales = splitList(values.locale);
	const terrain = {};
	for (const [option, flag] of Object.entries(TERRAIN_FLAGS))
		terrain[option] = values[flag] ?? TERRAIN_DEFAULTS[option];

	return {
		...toSourceOptions(values),
		maps: splitList(values.map, values.maps),
		tiles: splitList(values.tiles),
		tables: splitList(values.table, values.tables),
		locales: locales.length > 0 ? locales : ['enUS'],
		format,
		terrain,
		out: values.out,
		skipExisting: values['skip-existing'] ?? false,
		jobs: parseJobs(values.jobs),
		clean: values.clean ?? true
	};
};

/**
 * The reverse of toExportOptions(): flags that differ from the defaults.
 * @param {import('./job').ExportOptions} options
 * @returns {string[]}
 */
const toArguments = options => {
	const args = ['export', '--source', options.source];
	const add = (flag, value) => value !== undefined && value !== '' && args.push(flag, value);

	if (options.source === 'local')
		add('--local-path', options.localPath);

	add('--region', options.region);
	add('--build', options.build);
	add('--product', options.product);
	add('--version', options.version);

	if (options.maps.length > 0) {
		add('--maps', options.maps.join(','));
		if (options.tiles?.length > 0)
			add('--tiles', options.tiles.join(','));

		for (const [option, flag] of Object.entries(TERRAIN_FLAGS)) {
			if (options.terrain[option] !== TERRAIN_DEFAULTS[option])
				args.push(options.terrain[option] ? `--${flag}` : `--no-${flag}`);
		}
	}

	if (options.tables.length > 0) {
		add('--tables', options.tables.join(','));
		add('--locale', options.locales.join(','));
		add('--format', options.format);
	}

	add('--out', options.out);
	if (options.skipExisting)
		args.push('--skip-existing');

	if (options.jobs !== undefined)
		args.push('--jobs', String(options.jobs));

	if (!options.clean)
		args.push('--no-clean');

	return args;
};

/**
 * Quote arguments for a command line the user can copy.
 * @param {string[]} args
 */
const formatCommand = args => ['wow.export-cli', ...args]
	.map(arg => /^[\w.,:/\\=-]+$/.test(arg) ? arg : `"${arg}"`)
	.join(' ');

module.exports = { COMMANDS, INTERNAL_COMMANDS, TERRAIN_FLAGS, parse, toSourceOptions, toExportOptions, toArguments, formatCommand };
