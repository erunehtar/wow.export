// One function per command. Each returns an exit code.
const fsp = require('fs').promises;
const { CACHE_DIR, RESOURCE_DIR } = require('./paths');
const { UsageError, EXIT } = require('./errors');
const { toSourceOptions, toExportOptions, toArguments, formatCommand } = require('./options');
const { formatTable } = require('./ui');

const HELP = `Exports terrain and tables from World of Warcraft.

  wow.export-cli                      interactive mode
  wow.export-cli builds               list builds
  wow.export-cli maps                 list maps in a build
  wow.export-cli tables               list tables in a build
  wow.export-cli export [options]     export tables and/or terrain
  wow.export-cli cache clear          delete downloaded files

Source (all commands)
  --source <local|remote>   installation on this computer, or download (default: remote)
  --local-path <path>       World of Warcraft folder, for --source local
  --region <tag>            eu, us, kr, tw, cn (default: us)

Build (maps, tables, export); needed if the source has several
  --product <code>          for example wow_classic_era
  --version <version>       for example 1.15.8 or 1.15.8.64907
  --build <text>            part of the name shown by "builds"

Export
  --out <folder>            files go to <folder>/<product>/<version>/
  --maps <list>             map IDs, folder names or names, comma-separated
  --tiles <list>            only these tiles of the map, for example 31_35,31_36
  --tables <list>           table names, comma-separated
  --locale <list|all>       table languages (default: enUS)
  --format <csv|lua>        table format (default: csv)
  --skip-existing           keep files that already exist
  --jobs <count>            tiles to export at the same time (default: automatic)
  --no-clean                keep old logs and downloads; by default, logs older than
                            14 days and downloads unused for 30 days are deleted

Terrain contents; prefix with no- to leave out, for example --no-export-m2
  --export-wmo  --export-wmo-sets  --export-m2  --export-collision
  --export-liquids  --export-placements  --include-holes     (on by default)
  --export-foliage                                           (off by default)

Output
  --json                    print the result as JSON
  --verbose, --quiet        show more or less
  --no-color                plain text

Exit codes: 0 success, 1 something failed, 2 wrong arguments, 130 cancelled`;

const printJSON = value => console.log(JSON.stringify(value, null, '\t'));

const openBuild = async (values, ui) => {
	const session = require('./session');
	const options = toSourceOptions(values);

	const stopReporting = session.reportLoading(text => ui.setPhase(text));
	try {
		ui.setPhase('Looking up builds');
		await session.openSource(options);
		const build = session.selectBuild(session.getBuilds(), options);
		await session.loadBuild(build.index);
		return { session, build };
	} finally {
		stopReporting();
	}
};

const closeBuild = async ui => {
	ui.setPhase(null);
	await require('./cache').flush();
};

const builds = async (values, ui) => {
	const session = require('./session');
	ui.setPhase('Looking up builds');
	await session.openSource(toSourceOptions(values));
	ui.setPhase(null);

	const list = session.getBuilds().map(({ product, version, label }) => ({ product, version, label }));
	if (values.json)
		printJSON(list);
	else
		console.log(formatTable(list.map(e => [e.product, e.version, e.label])));

	return EXIT.SUCCESS;
};

const maps = async (values, ui) => {
	const { session } = await openBuild(values, ui);
	ui.setPhase('Reading maps');
	const list = (await session.addTiles(await session.getMaps()))
		.map(({ id, directory, name, tiles }) => ({ id, directory, name, tiles: tiles.length }));
	await closeBuild(ui);

	if (values.json)
		printJSON(list);
	else
		console.log(formatTable([['ID', 'FOLDER', 'TILES', 'NAME'], ...list.map(e => [e.id, e.directory, e.tiles, e.name])]));

	return EXIT.SUCCESS;
};

const tables = async (values, ui) => {
	const { session } = await openBuild(values, ui);
	const list = session.getTables();
	await closeBuild(ui);

	if (values.json)
		printJSON(list);
	else
		console.log(list.join('\n'));

	return EXIT.SUCCESS;
};

/**
 * Maps, tables and languages at once, for interactive mode, which runs this in a process of its own. The
 * app's modules can only open one build per process.
 */
const contents = async (values, ui) => {
	const { session, build } = await openBuild(values, ui);
	ui.setPhase('Reading maps');
	const maps = (await session.addTiles(await session.getMaps()))
		.map(({ id, directory, name, tiles }) => ({ id, directory, name, tiles: tiles.length }));
	const tables = session.getTables();
	await closeBuild(ui);

	printJSON({ maps, tables, locales: session.getLocales(build) });
	return EXIT.SUCCESS;
};

const runAndReport = async (options, ui, json = false) => {
	const { runExport, getExitCode, printSummary } = require('./job');
	const summary = await runExport(options, ui);
	const exitCode = getExitCode(summary);

	printSummary(summary, ui);
	if (json)
		printJSON({ exitCode, ...summary });

	return exitCode;
};

const interactive = async ui => {
	const { askExportOptions } = require('./interactive');
	const options = await askExportOptions();
	if (options === null) {
		ui.info('Cancelled');
		return EXIT.CANCELLED;
	}

	const exitCode = await runAndReport(options, ui);
	ui.info(`The same as a command: ${formatCommand(toArguments(options))}`);
	return exitCode;
};

const exportCommand = (values, ui) => runAndReport(toExportOptions(values), ui, values.json);

const cache = async (values, ui, [action]) => {
	if (action !== 'clear')
		throw new UsageError('Use "cache clear" to delete downloaded files');

	for (const dir of [CACHE_DIR, RESOURCE_DIR])
		await fsp.rm(dir, { recursive: true, force: true });

	ui.success(`Deleted ${CACHE_DIR}`);
	if (values.json)
		printJSON({ deleted: CACHE_DIR });

	return EXIT.SUCCESS;
};

module.exports = { HELP, interactive, builds, maps, tables, contents, export: exportCommand, cache };
