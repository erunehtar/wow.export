// Remembers placement files that were written without some of their models. They exist, so
// --skip-existing would keep them; this list makes a later run write them again.
const fs = require('fs');
const atomic = require('./atomic');
const { INCOMPLETE_FILE } = require('./paths');

const read = () => {
	try {
		return JSON.parse(fs.readFileSync(INCOMPLETE_FILE, 'utf8'));
	} catch {
		return {};
	}
};

/**
 * Paths of every placement file to write again: those of tiles and of the WMOs on them.
 * @returns {string[]}
 */
const getFiles = () => Object.entries(read()).flat(2);

/**
 * Record the outcome of a tile.
 * @param {string} tileFile Placement file of the tile.
 * @param {{error: string|null, failedObjects: object[], failedDoodads: object[]}} result
 */
const update = async (tileFile, { error, failedObjects, failedDoodads }) => {
	const entries = read();
	if (failedObjects.length > 0 || failedDoodads.length > 0)
		entries[tileFile] = [...new Set(failedDoodads.map(e => e.wmoFile))];
	else if (error === null && tileFile in entries)
		delete entries[tileFile];
	else
		return;

	await atomic.writeFile(INCOMPLETE_FILE, JSON.stringify(entries, null, '\t'));
};

module.exports = { getFiles, update };
