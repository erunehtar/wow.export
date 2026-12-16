// Small downloads every process needs: the table list and the decryption keys. The main process
// fetches them once and workers read the same copies, so all of them work from the same data.
const fsp = require('fs').promises;
const path = require('path');
const atomic = require('./atomic');
const log = require('./log');
const cache = require('./cache');
const { RESOURCE_DIR } = require('./paths');
const { requireApp } = require('./host');

const RESOURCES = {
	dbdManifest: { file: 'dbd-manifest.json', urlKeys: ['dbdFilenameURL', 'dbdFilenameFallbackURL'] },
	tactKeys: { file: 'tact-keys.txt', urlKeys: ['tactKeysURL', 'tactKeysFallbackURL'] }
};

const contents = {};

const download = async (generics, urls) => {
	const response = await generics.get(urls);
	if (!response?.ok)
		throw new Error(`HTTP ${response?.status}`);

	return response.text();
};

/**
 * @param {object} config
 * @param {boolean} useStored Use what the main process has already downloaded.
 */
const load = async (config, useStored) => {
	const generics = requireApp('generics');

	await Promise.all(Object.entries(RESOURCES).map(async ([name, { file, urlKeys }]) => {
		if (contents[name] !== undefined)
			return;

		const storedFile = path.join(RESOURCE_DIR, file);
		if (useStored) {
			contents[name] = await fsp.readFile(storedFile, 'utf8');
			return;
		}

		try {
			contents[name] = await download(generics, urlKeys.map(key => config[key]));
			await fsp.mkdir(RESOURCE_DIR, { recursive: true });
			await atomic.writeFile(storedFile, contents[name]);
		} catch (e) {
			contents[name] ??= await fsp.readFile(storedFile, 'utf8').catch(() => {
				throw new Error(`Could not download ${urlKeys.map(key => config[key]).join(' or ')}: ${e.message}`);
			});
			log.write('WARNING: Could not update %s, using the existing copy: %s', file, e.message);
		}
	}));
};

/**
 * Give the loaded resources to the app's modules, which would otherwise download them again.
 */
const apply = async config => {
	const generics = requireApp('generics');
	const BufferWrapper = requireApp('buffer');
	const { get, downloadFile } = generics;

	cache.setDecryptionKeys(contents.tactKeys);

	const matches = (urls, key) => Array.isArray(urls) && urls[0] === config[key];

	generics.get = urls => matches(urls, 'tactKeysURL')
		? Promise.resolve({ ok: true, text: async () => contents.tactKeys })
		: get(urls);

	generics.downloadFile = (urls, ...args) => matches(urls, 'dbdFilenameURL')
		? Promise.resolve(new BufferWrapper(Buffer.from(contents.dbdManifest)))
		: downloadFile(urls, ...args);

	try {
		await requireApp('casc/tact-keys').load();
		await requireApp('casc/dbd-manifest').prepareManifest();
	} finally {
		Object.assign(generics, { get, downloadFile });
	}

	if (requireApp('casc/dbd-manifest').getAllTableNames().length === 0)
		throw new Error('The table list (DBD manifest) is empty or could not be read');
};

module.exports = { load, apply };
