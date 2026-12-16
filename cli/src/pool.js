// Exports tiles in several processes at once. The main process hands out the tiles and decides
// which process exports a model that several of them need.
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const log = require('./log');
const output = require('./output');
const { ModelRegistry } = require('./registry');
const { pluralize } = require('./ui');

const WORKER_SCRIPT = path.join(__dirname, 'worker.js');

// Measured: each process holds the whole file index, and more than 8 gain next to nothing.
const WORKER_MEMORY = 2.25 * 1024 ** 3;
const MEMORY_RESERVE = 2 * 1024 ** 3;
const MAX_DEFAULT_JOBS = 8;

// Memory use peaks while a worker loads the build, so they do not all start together.
const MAX_LOADING = 3;

// Starting a worker takes as long as exporting a few tiles.
const MIN_TILES_PER_WORKER = 4;

/**
 * How many tiles to export at once if the user does not say.
 */
const getDefaultJobs = (tileCount, { cores = os.availableParallelism(), freeMemory = os.freemem() } = {}) => Math.max(1, Math.min(
	MAX_DEFAULT_JOBS,
	Math.floor(cores / 2),
	Math.floor((freeMemory - MEMORY_RESERVE) / WORKER_MEMORY),
	Math.floor(tileCount / MIN_TILES_PER_WORKER)
));

class WorkerPool {
	#queue;
	#registry = new ModelRegistry();
	#workers = new Set();
	#loading = new Set();
	#waiting = []; // Resolved when a worker has finished loading.
	#nextID = 1;
	#spareWorkers;
	#lastFatalError = null;
	#results = Promise.resolve();

	/**
	 * @param {object[]} tiles
	 * @param {object} options
	 * @param {number} options.jobs
	 * @param {object} options.setup Sent to every worker; see worker.js.
	 * @param {string} options.outDir
	 * @param {AbortSignal} options.signal Stops handing out tiles; those in progress are finished.
	 * @param {function(number, object, string)} options.onStatus
	 * @param {function(number, object, object): Promise} options.onResult
	 * @param {function(object)} options.onLog
	 * @param {string} [options.script] Other worker script, for tests.
	 * @param {function(): number} [options.getFreeMemory] For tests.
	 */
	constructor(tiles, options) {
		this.#queue = [...tiles];
		this.options = { getFreeMemory: os.freemem, ...options };
		this.jobs = Math.min(options.jobs, tiles.length);

		// Crashed workers are replaced, but not forever.
		this.#spareWorkers = this.jobs;
	}

	async run() {
		await Promise.all(Array.from({ length: this.jobs }, () => this.#runWorker()));
		await this.#results;

		if (this.#queue.length > 0 && !this.options.signal.aborted) {
			const reason = this.#lastFatalError ?? 'too many workers crashed';
			log.write('WARNING: %s left when the last worker stopped: %s', pluralize(this.#queue.length, 'tile'), reason);
			for (const tile of this.#queue.splice(0))
				await this.options.onResult(0, tile, { error: `Not exported: ${reason}`, failedObjects: [], failedDoodads: [] });
		}
	}

	/**
	 * Stop everything at once.
	 */
	kill() {
		this.#queue = [];
		for (const { child } of this.#workers) {
			child.kill('SIGKILL');
			output.removeTempFiles(this.options.outDir, child.pid);
		}
	}

	/**
	 * Run one worker until there is nothing left to do, replacing it if it crashes. While
	 * memory is short, the workers already running carry on alone.
	 */
	async #runWorker() {
		while (this.#loading.size >= MAX_LOADING)
			await new Promise(resolve => this.#waiting.push(resolve));

		if (this.#queue.length === 0 || this.options.signal.aborted)
			return;

		if (this.#workers.size > 0 && this.options.getFreeMemory() < WORKER_MEMORY) {
			log.write('WARNING: Continuing with %s; there is not enough free memory for more', pluralize(this.#workers.size, 'worker'));
			return;
		}

		const crashed = await this.#runProcess();
		if (crashed && this.#spareWorkers > 0) {
			this.#spareWorkers--;
			await this.#runWorker();
		}
	}

	#onLoaded(worker) {
		if (this.#loading.delete(worker))
			this.#waiting.shift()?.();
	}

	#runProcess() {
		const { options } = this;
		const child = fork(options.script ?? WORKER_SCRIPT, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced' });
		const worker = { id: this.#nextID++, child, tile: null, isFinished: false, fatalError: null, stderr: '' };
		this.#workers.add(worker);
		this.#loading.add(worker);

		// Only crashes of Node itself end up here, such as running out of memory.
		child.stderr.setEncoding('utf8').on('data', text => worker.stderr = (worker.stderr + text).slice(-4000));

		return new Promise(resolve => {
			child.on('message', message => this.#onMessage(worker, message));
			child.on('error', error => log.write('WARNING: Worker %d: %s', worker.id, error.message));
			child.on('close', (code, signal) => {
				this.#workers.delete(worker);
				this.#onLoaded(worker);
				const crashed = !worker.isFinished;
				if (crashed)
					this.#onCrash(worker, signal ?? `code ${code}`);

				output.removeTempFiles(options.outDir, child.pid);
				resolve(crashed);
			});

			this.#send(worker, { type: 'setup', id: worker.id, ...options.setup });
		});
	}

	#send({ child }, message) {
		// The worker may just have died; its 'close' event deals with that.
		if (child.connected)
			child.send(message, () => {});
	}

	#handOut(worker) {
		worker.tile = this.options.signal.aborted ? null : this.#queue.shift() ?? null;
		if (worker.tile === null) {
			worker.isFinished = true;
			this.#send(worker, { type: 'finish' });
			return;
		}

		this.options.onStatus(worker.id, worker.tile, '');
		this.#send(worker, { type: 'tile', map: worker.tile.map.id, index: worker.tile.index });
	}

	#report(worker, tile, result) {
		// One after the other, so results are recorded in order.
		this.#results = this.#results.then(() => this.options.onResult(worker.id, tile, result));
	}

	async #onMessage(worker, message) {
		switch (message.type) {
			case 'ready':
				this.#onLoaded(worker);
				return this.#handOut(worker);

			case 'status':
				if (worker.tile)
					this.options.onStatus(worker.id, worker.tile, message.text);

				return;

			case 'result':
				this.#report(worker, worker.tile, message.result);
				return this.#handOut(worker);

			case 'claim': {
				const result = await this.#registry.claim(message.key, worker, message.model);
				return this.#send(worker, { type: 'claimed', request: message.request, result });
			}

			case 'settle':
				return this.#registry.settle(message.key, message.error);

			case 'log':
				return this.options.onLog(message.entry);

			case 'fatal':
				worker.fatalError = this.#lastFatalError = message.error;
		}
	}

	#onCrash(worker, reason) {
		const details = worker.stderr.match(/FATAL ERROR: .*/)?.[0] ?? worker.fatalError;
		const error = `The worker stopped unexpectedly (${details ?? reason})`;
		log.write('WARNING: Worker %d: %s', worker.id, `${error}\n${worker.stderr}`.trimEnd());

		const models = this.#registry.abandon(worker, error);
		if (worker.tile) {
			const failedModels = models.map(model => ({ ...model, error }));
			this.#report(worker, worker.tile, { error, failedObjects: [], failedDoodads: [], failedModels });
			worker.tile = null;
		}
	}
}

module.exports = { WorkerPool, getDefaultJobs };
