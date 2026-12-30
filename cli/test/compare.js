// Compares an export with a reference export of the same build:
//   node test/compare.js <export folder> <reference folder>
// The export may cover fewer tiles than the reference. Every file in it must match, and nothing
// that belongs to an exported tile or model may be missing.
const fs = require('fs');
const path = require('path');

const listFiles = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
	.filter(entry => entry.isFile())
	.map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'));

// The tile or model a file belongs to: adt_1_2.obj, adt_1_2_ModelPlacementInformation.csv, adt_1_2.impassable.json, inn_set0.liquid.json, liquid_1_2.json...
const getSubject = file => file
	.replace(/(\.phys|\.liquid|\.impassable)?\.[a-z]+$/, '')
	.replace(/_ModelPlacementInformation$/, '')
	.replace(/\/liquid_(\d+_\d+)$/, '/adt_$1');

const compare = (exportDir, referenceDir) => {
	const exported = listFiles(exportDir);
	const exportedSet = new Set(exported);
	const subjects = new Set(exported.map(getSubject));
	const result = { same: 0, different: [], extra: [], missing: [] };

	for (const file of exported) {
		const reference = path.join(referenceDir, file);
		if (!fs.existsSync(reference))
			result.extra.push(file);
		else if (fs.readFileSync(path.join(exportDir, file)).equals(fs.readFileSync(reference)))
			result.same++;
		else
			result.different.push(file);
	}

	const folders = new Set(exported.map(file => path.posix.dirname(file)));
	for (const folder of folders) {
		const dir = path.join(referenceDir, folder);
		for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
			const file = path.posix.join(folder, name);
			if (!exportedSet.has(file) && subjects.has(getSubject(file)) && fs.statSync(path.join(dir, name)).isFile())
				result.missing.push(file);
		}
	}

	return result;
};

if (require.main === module) {
	const [exportDir, referenceDir] = process.argv.slice(2);
	if (!exportDir || !referenceDir) {
		console.error('Usage: node test/compare.js <export folder> <reference folder>');
		process.exit(2);
	}

	const result = compare(exportDir, referenceDir);
	console.log(`${result.same} files are identical`);
	for (const kind of ['different', 'extra', 'missing']) {
		console.log(`${result[kind].length} ${kind}`);
		for (const file of result[kind].slice(0, 30))
			console.log(`  ${file}`);
	}

	process.exitCode = result.different.length + result.extra.length + result.missing.length > 0 ? 1 : 0;
}

module.exports = { compare };
