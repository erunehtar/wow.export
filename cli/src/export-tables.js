// Exports DB2 tables as CSV or Lua.
const path = require('path');
const fsp = require('fs').promises;
const log = require('./log');
const output = require('./output');
const { requireApp } = require('./host');

const FORMATS = ['csv', 'lua'];

/**
 * Wrap CSV text as a Lua file defining one string.
 */
const toLua = (csv, buildLabel) => {
	// Use a bracket level the data does not contain.
	let level = '';
	while (csv.includes(`]${level}]`))
		level += '=';

	return `-- Extracted from ${buildLabel}\nlocal csv = [${level}[\n${csv}]${level}]\n`;
};

/**
 * Blizzard encrypts some rows, mostly of unreleased content. The app leaves out those it has no
 * key for and only says so in the log.
 * @param {object} reader A parsed WDCReader.
 * @returns {{rows: number, keys: string[]}} The rows left out and the keys they need.
 */
const getEncryptedRows = ({ sections }) => {
	if (!Array.isArray(sections) || sections.some(section => typeof section.isEncrypted !== 'boolean'))
		throw new Error('WDCReader no longer marks encrypted sections; cli/src/export-tables.js needs updating');

	const encrypted = sections.filter(section => section.isEncrypted).map(section => section.header);
	return {
		rows: encrypted.reduce((sum, header) => sum + header.recordCount + (header.copyTableCount ?? 0), 0),
		keys: [...new Set(encrypted.map(header => header.tactKeyHash.toString(16).toUpperCase().padStart(16, '0')))]
	};
};

/**
 * @param {string} table
 * @param {string} locale
 * @param {{outDir: string, format: string, buildLabel: string}} options
 * @returns {Promise<{status: 'exported'|'skipped'|'missing', reason?: string, file: string, encrypted?: {rows: number, keys: string[]}}>}
 */
const exportTable = async (table, locale, { outDir, format, buildLabel }) => {
	const core = requireApp('core');
	const generics = requireApp('generics');
	const { flags } = requireApp('casc/locale-flags');
	const WDCReader = requireApp('db/WDCReader');
	const CSVWriter = requireApp('3D/writers/CSVWriter');
	const FileWriter = requireApp('file-writer');
	const manifest = requireApp('casc/dbd-manifest');

	const { casc, config } = core.view;
	const file = path.join(outDir, `${table}-${locale}.${format}`);

	if (!config.overwriteFiles && await generics.fileExists(file))
		return { status: 'skipped', reason: 'file exists', file };

	log.write('Exporting %s for locale %s -> %s', table, locale, file);

	const previousLocale = casc.locale;
	casc.locale = flags[locale];
	try {
		if (!casc.fileExists(manifest.getByTableName(table)))
			return { status: 'missing', reason: `not available in ${locale}`, file };

		const reader = new WDCReader(`DBFilesClient/${table}.db2`);
		await reader.parse();

		const encrypted = getEncryptedRows(reader);
		const rows = reader.getAllRows();
		if (rows.size === 0)
			return { status: 'missing', reason: encrypted.rows > 0 ? 'all rows are encrypted' : 'table is empty', file, encrypted };

		// ID goes first.
		const headers = [...reader.schema.keys()];
		const idIndex = headers.findIndex(header => header.toUpperCase() === 'ID');
		if (idIndex > 0)
			headers.unshift(...headers.splice(idIndex, 1));

		const csvFile = format === 'lua' ? `${file}.csv` : file;
		const csv = new CSVWriter(csvFile);
		csv.addField(...headers);
		for (const row of rows.values())
			csv.addRow(row);

		await csv.write(true);
		await output.flush();

		if (format === 'lua') {
			const writer = new FileWriter(file);
			const lua = toLua(await fsp.readFile(csvFile, 'utf8'), buildLabel);
			await writer.writeLine(lua.slice(0, -1)); // writeLine() adds the final line break.
			writer.close();
			await output.flush();
			await fsp.rm(csvFile);
		}

		return { status: 'exported', file, encrypted };
	} finally {
		casc.locale = previousLocale;
	}
};

module.exports = { exportTable, getEncryptedRows, toLua, FORMATS };
