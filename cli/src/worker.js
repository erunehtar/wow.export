// A worker process of pool.js: opens the same build as the main process and exports the tiles it
// is given.
const log = require('./log');

const STATUS_INTERVAL = 150;

const send = message => {
	if (process.connected)
		process.send(message, () => {});
};

/**
 * Asks the main process who exports a model.
 */
class RemoteRegistry {
	#results = new Map(); // key -> result, for models known to be finished.
	#requests = new Map();
	#nextRequest = 1;

	claim(key, owner, model) {
		const known = this.#results.get(key);
		if (known)
			return Promise.resolve(known);

		return new Promise(resolve => {
			const request = this.#nextRequest++;
			this.#requests.set(request, { key, resolve });
			send({ type: 'claim', request, key, model });
		});
	}

	onClaimed({ request, result }) {
		const { key, resolve } = this.#requests.get(request);
		this.#requests.delete(request);
		if (result !== null)
			this.#results.set(key, result);

		resolve(result);
	}

	settle(key, error) {
		this.#results.set(key, { error });
		send({ type: 'settle', key, error });
	}
}

const registry = new RemoteRegistry();
const maps = new Map();

/**
 * @param {object} setup
 * @param {number} setup.id
 * @param {string} setup.logFile
 * @param {boolean} setup.verbose Forward every log line.
 * @param {object} setup.source Options for session.openSource().
 * @param {object[]} setup.builds Builds of the source, so every process sees the same ones.
 * @param {number} setup.buildIndex
 * @param {boolean} setup.useBinaryListfile
 * @param {object[]} setup.maps
 * @param {object} setup.export Options for terrain.applyOptions().
 * @param {object} setup.hooks Options for hooks.configure().
 */
const setUp = async setup => {
	log.open(setup.logFile, `[w${setup.id}] `);
	log.subscribe(({ level, message, parameters, reported }) => {
		if (setup.verbose || (level !== 'info' && !reported))
			send({ type: 'log', entry: { level, message, parameters: [], reported } });
	});

	const session = require('./session');
	await session.openSource(setup.source, setup.builds);
	await session.loadBuild(setup.buildIndex, { useStored: true, useBinaryListfile: setup.useBinaryListfile });

	for (const map of setup.maps) {
		session.registerMap(map);
		maps.set(map.id, map);
	}

	require('./output').useExportDirectory(setup.export.outDir);
	require('./export-terrain').applyOptions(setup.export);
	require('./hooks').configure({ ...setup.hooks, registry });
};

const exportTile = async ({ map, index }) => {
	let lastStatus = 0;
	const onStatus = text => {
		const now = Date.now();
		if (now - lastStatus >= STATUS_INTERVAL) {
			lastStatus = now;
			send({ type: 'status', text });
		}
	};

	const result = await require('./export-terrain').exportTile(maps.get(map), index, onStatus);
	send({ type: 'result', result });
};

const finish = async () => {
	await require('./cache').flush();
	log.close();
	process.exit();
};

const onMessage = async message => {
	switch (message.type) {
		case 'setup':
			await setUp(message);
			return send({ type: 'ready' });

		case 'tile': return exportTile(message);
		case 'claimed': return registry.onClaimed(message);
		case 'finish': return finish();
	}
};

const fail = error => {
	log.write('Failed to run worker: %s', error.stack);
	log.close();
	process.send({ type: 'fatal', error: error.message }, () => process.exit(1));
};

process.on('message', message => onMessage(message).catch(fail));
process.on('uncaughtException', fail);

// Ctrl+C reaches every process of the terminal. The main process decides what happens.
process.on('SIGINT', () => {});
process.on('disconnect', () => process.exit(1));
