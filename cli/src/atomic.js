// Files appear under their final name only once complete, so a killed run or a second process can
// never leave or see a half-written one.
const fsp = require('fs').promises;

const RENAME_ATTEMPTS = 6;
let counter = 0;

const uniqueSuffix = () => `${process.pid}-${counter++}.tmp`;

/**
 * Rename, retrying the brief sharing errors virus scanners and indexers cause on Windows.
 */
const rename = async (from, to) => {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fsp.rename(from, to);
		} catch (e) {
			if (attempt === RENAME_ATTEMPTS || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code))
				throw e;

			await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt));
		}
	}
};

const writeFile = async (file, data) => {
	const temp = `${file}.${uniqueSuffix()}`;
	try {
		await fsp.writeFile(temp, data);
		await rename(temp, file);
	} catch (e) {
		await fsp.rm(temp, { force: true }).catch(() => {});
		throw e;
	}
};

module.exports = { rename, writeFile, uniqueSuffix };
