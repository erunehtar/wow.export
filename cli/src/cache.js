// Replaces the storage of the app's BuildCache. The app rewrites one shared integrity file after
// every download, which is slow and unsafe with several processes. Here each entry has its own
// hash file, and everything is moved into place once complete.
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const atomic = require('./atomic');
const log = require('./log');
const { requireApp } = require('./host');

const HASH_EXTENSION = '.sha1';
const DECRYPTED_EXTENSION = '.data';
const DAY = 24 * 60 * 60 * 1000;
const pending = new Set();

let keyVersion = '';

/**
 * Parts of a file whose key is unknown are cached as zeros. Tie decrypted files to the keys they
 * were decrypted with, so a key that is published later is not ignored.
 * @param {string} tactKeys
 */
const setDecryptionKeys = tactKeys => {
	keyVersion = crypto.createHash('sha1').update(tactKeys).digest('hex').slice(0, 8);
};

/**
 * Note on the hash file that an entry is still used, for cleanup.js. Once a day is enough.
 */
const markUsed = async filePath => {
	const file = filePath + HASH_EXTENSION;
	try {
		const { mtimeMs } = await fsp.stat(file);
		if (Date.now() - mtimeMs > DAY)
			await fsp.utimes(file, new Date(), new Date());
	} catch {
		// Then it is downloaded again some day.
	}
};

const readEntry = async (filePath, BufferWrapper) => {
	const [data, expected] = await Promise.all([
		BufferWrapper.readFile(filePath),
		fsp.readFile(filePath + HASH_EXTENSION, 'utf8')
	]);

	const hash = data.calculateHash('sha1', 'hex');
	if (hash !== expected) {
		log.write('Bad integrity for file %s, rejecting cache (%s != %s)', filePath, hash, expected);
		return null;
	}

	await markUsed(filePath);
	return data;
};

const storeEntry = async (filePath, data) => {
	await fsp.mkdir(path.dirname(filePath), { recursive: true });

	const hash = data.calculateHash('sha1', 'hex');
	try {
		await atomic.writeFile(filePath, data.raw);
	} catch (e) {
		// A file that another process has mapped into memory cannot be replaced on Windows. That
		// is fine if it already holds the same data.
		const existing = await fsp.readFile(filePath).catch(() => null);
		if (existing === null || !existing.equals(data.raw))
			throw e;
	}

	await atomic.writeFile(filePath + HASH_EXTENSION, hash);
};

const install = () => {
	const BuildCache = requireApp('casc/build-cache');
	const BufferWrapper = requireApp('buffer');
	const proto = BuildCache.prototype;

	for (const method of ['getFile', 'storeFile', 'getFilePath', 'saveManifest']) {
		if (typeof proto[method] !== 'function')
			throw new Error(`BuildCache.${method}() no longer exists; cli/src/cache.js needs updating`);
	}

	const { getFilePath } = proto;
	proto.getFilePath = function (file, dir) {
		if (file.endsWith(DECRYPTED_EXTENSION))
			file = `${file.slice(0, -DECRYPTED_EXTENSION.length)}-${keyVersion}${DECRYPTED_EXTENSION}`;

		return getFilePath.call(this, file, dir);
	};

	proto.getFile = async function (file, dir) {
		try {
			return await readEntry(this.getFilePath(file, dir), BufferWrapper);
		} catch {
			return null; // Not cached.
		}
	};

	// Never rejects: most callers do not wait for it, and a file that was not cached is
	// simply downloaded again.
	proto.storeFile = function (file, data, dir) {
		const filePath = this.getFilePath(file, dir);
		const stored = storeEntry(filePath, data)
			.catch(e => log.write('WARNING: Could not cache %s: %s', filePath, e.message))
			.finally(() => pending.delete(stored));

		pending.add(stored);
		return stored;
	};

	proto.saveManifest = function () {
		const saved = atomic.writeFile(this.manifestPath, JSON.stringify(this.meta))
			.catch(e => log.write('WARNING: Could not save %s: %s', this.manifestPath, e.message))
			.finally(() => pending.delete(saved));

		pending.add(saved);
		return saved;
	};
};

/**
 * Wait until everything handed to the cache is on disk.
 */
const flush = async () => {
	while (pending.size > 0)
		await Promise.all([...pending]);
};

module.exports = { install, flush, setDecryptionKeys };
