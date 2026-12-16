// Tab completion for folders.
const fs = require('fs');
const path = require('path');

const isWindows = process.platform === 'win32';

const listDrives = () => Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:`)
	.filter(drive => fs.existsSync(`${drive}\\`));

const isFolder = (parent, entry) => {
	if (!entry.isSymbolicLink())
		return entry.isDirectory();

	try {
		return fs.statSync(path.join(parent, entry.name)).isDirectory();
	} catch {
		return false; // A link to something that no longer exists.
	}
};

/**
 * @param {string} parent Ends with a separator; empty for the drives of the computer.
 * @returns {string[]} Names of the folders in it; none if it cannot be read.
 */
const listFolders = parent => {
	if (parent === '')
		return isWindows ? listDrives() : [];

	try {
		return fs.readdirSync(parent, { withFileTypes: true }).filter(entry => isFolder(parent, entry)).map(entry => entry.name);
	} catch {
		return [];
	}
};

const getCommonStart = names => {
	const [first, ...others] = names;
	let length = first.length;
	for (const name of others) {
		while (!name.toLowerCase().startsWith(first.slice(0, length).toLowerCase()))
			length--;
	}

	return first.slice(0, length);
};

/**
 * Complete the last part of a path as far as it is certain.
 * @param {string} text
 * @param {function(string): string[]} [list]
 * @returns {{text: string, matches: string[]}} matches: the folders it could be.
 */
const completePath = (text, list = listFolders) => {
	const [, parent, start] = text.match(/^(.*[\\/])?(.*)$/s);
	const matches = list(parent ?? '')
		.filter(name => name.toLowerCase().startsWith(start.toLowerCase()))
		.filter(name => start !== '' || !/^[.$]/.test(name)) // Hidden and system folders only if asked for.
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

	if (matches.length === 0)
		return { text, matches };

	const separator = text.match(/[\\/]/)?.[0] ?? path.sep;
	return { text: (parent ?? '') + getCommonStart(matches) + (matches.length === 1 ? separator : ''), matches };
};

module.exports = { completePath, listFolders };
