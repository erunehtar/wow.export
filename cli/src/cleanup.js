// Deletes logs and downloaded game files that are no longer used. The app itself only cleans up
// its folders of builds.
const fsp = require('fs').promises;
const path = require('path');
const log = require('./log');
const { CACHE_DIR, LOG_DIR } = require('./paths');

const DAY = 24 * 60 * 60 * 1000;
const LOG_DAYS = 14;
const DOWNLOAD_DAYS = 30;

const LOG_NAME = /^\d{8}-\d{6}-\d+\.log$/;
const DOWNLOAD_DIRS = [path.join(CACHE_DIR, 'data'), path.join(CACHE_DIR, 'indices')];

const listFiles = async dir => {
	const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
	const files = await Promise.all(entries.filter(entry => entry.isFile()).map(async ({ name }) => {
		const file = path.join(dir, name);
		const stat = await fsp.stat(file).catch(() => null); // Another process may have removed it.
		return stat && { name, file, size: stat.size, time: stat.mtimeMs };
	}));

	return files.filter(Boolean);
};

/**
 * Files that have not been used for a while.
 * @returns {Promise<Array<{file: string, size: number}>>}
 */
const findOldFiles = async (now = Date.now()) => {
	const old = (await listFiles(LOG_DIR))
		.filter(({ name, file, time }) => LOG_NAME.test(name) && file !== log.file && now - time > LOG_DAYS * DAY);

	for (const dir of DOWNLOAD_DIRS) {
		// cache.js marks an entry as used on its hash file, so look at both files together.
		const entries = Map.groupBy(await listFiles(dir), ({ name }) => name.replace(/\.sha1$/, ''));
		for (const files of entries.values()) {
			if (files.every(({ time }) => now - time > DOWNLOAD_DAYS * DAY))
				old.push(...files);
		}
	}

	return old.map(({ file, size }) => ({ file, size }));
};

/**
 * @returns {Promise<{files: number, bytes: number}>} What was deleted.
 */
const deleteOldFiles = async now => {
	const deleted = { files: 0, bytes: 0 };
	for (const { file, size } of await findOldFiles(now)) {
		try {
			await fsp.rm(file);
			deleted.files++;
			deleted.bytes += size;
		} catch (e) {
			log.write('Kept old file %s: %s', file, e.message); // In use, or already gone.
		}
	}

	return deleted;
};

module.exports = { findOldFiles, deleteOldFiles, LOG_DAYS, DOWNLOAD_DAYS };
