// Tracks the files an export writes. The app's writers do not wait for their files to finish, so
// the CLI replaces their FileWriter with one that can be waited for, reports write errors, and
// moves each file into place only once it is complete.
const fs = require('fs');
const path = require('path');
const atomic = require('./atomic');

const TEMP_FOLDER = '.wow.export-cli';

const pending = new Set();
let writeErrors = [];
let tempDir = null;

const isProcessAlive = pid => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e.code === 'EPERM';
	}
};

/**
 * Choose where unfinished files go. It sits inside the export folder, because files can only be
 * moved into place within one drive.
 * @param {string} exportDir
 */
const useExportDirectory = exportDir => {
	const root = path.join(exportDir, TEMP_FOLDER);

	// Clear what earlier runs left behind if they were killed.
	if (fs.existsSync(root)) {
		for (const name of fs.readdirSync(root)) {
			if (!isProcessAlive(Number(name)))
				fs.rmSync(path.join(root, name), { recursive: true, force: true });
		}
	}

	tempDir = path.join(root, String(process.pid));
	fs.mkdirSync(tempDir, { recursive: true });
};

/**
 * Remove the folder for unfinished files, of this process or of a worker that died.
 * @param {string} exportDir
 * @param {number} [pid]
 */
const removeTempFiles = (exportDir, pid = process.pid) => {
	const root = path.join(exportDir, TEMP_FOLDER);
	try {
		fs.rmSync(path.join(root, String(pid)), { recursive: true, force: true });
		fs.rmdirSync(root);
	} catch {
		// Still in use by another process.
	}
};

/**
 * Wait until every file written so far is complete. Throws if any could not be written.
 */
const flush = async () => {
	while (pending.size > 0)
		await Promise.allSettled([...pending]);

	if (writeErrors.length > 0) {
		const [error] = writeErrors;
		writeErrors = [];
		throw error;
	}
};

/**
 * @param {typeof import('../../src/js/file-writer')} FileWriter
 */
const createTrackedFileWriter = FileWriter => class TrackedFileWriter extends FileWriter {
	constructor(file, encoding) {
		if (tempDir === null)
			throw new Error('Export directory must be chosen before writing files');

		const temp = path.join(tempDir, atomic.uniqueSuffix());
		super(temp, encoding);

		this.target = file;
		this.temp = temp;
		this.error = null;

		this.stream.on('error', error => {
			this.error ??= error;
			this._drain(); // A failed stream never drains; do not leave writeLine() waiting.
		});
	}

	async writeLine(line) {
		// close() reports the error; writing on would wait forever.
		if (this.error === null)
			await super.writeLine(line);
	}

	close() {
		const done = this.#finish();
		pending.add(done);
		done.catch(error => writeErrors.push(new Error(`Could not write ${this.target}: ${error.message}`)))
			.finally(() => pending.delete(done));

		return done;
	}

	async #finish() {
		await new Promise(resolve => {
			if (this.error)
				return resolve();

			this.stream.once('close', resolve);
			this.stream.end();
		});

		if (this.error)
			throw this.error;

		await atomic.rename(this.temp, this.target);
	}
};

module.exports = { createTrackedFileWriter, useExportDirectory, removeTempFiles, flush, TEMP_FOLDER };
