// Stands in for the app's src/js/log.js: same functions, but writes to one file per run and hands
// lines worth showing to the console UI.
const fs = require('fs');
const path = require('path');
const util = require('util');

const FLUSH_DELAY = 250;
const FLUSH_SIZE = 64 * 1024;

// The app's log calls carry no severity. These only decide how a line looks; results and exit
// codes never depend on them.
const ERROR_PATTERNS = [
	/^Failed to export /,
	/^Failed to load doodad /,
	/^Error: /
];

const WARNING_PATTERNS = [
	/^WARNING/,
	/^Failed to /i,
	/^fetch failed /,
	/^Unable to (?!load cache integrity)/i,
	/^All download attempts failed/,
	/^Bad integrity for file /,
	/^Error /,
	/^Invalid /,
	/^No (remote|table|encoding) /
];

// Failures the export results already report by name, so the console does not need these lines too.
const REPORTED_PATTERNS = ERROR_PATTERNS;

const classify = message => {
	if (ERROR_PATTERNS.some(p => p.test(message)))
		return 'error';

	return WARNING_PATTERNS.some(p => p.test(message)) ? 'warning' : 'info';
};

let descriptor = null;
let filePath = null;
let linePrefix = '';
let buffer = '';
let flushTimer = null;
let markTimer = 0;
const listeners = new Set();

const flush = () => {
	clearTimeout(flushTimer);
	flushTimer = null;

	if (descriptor === null || buffer.length === 0)
		return;

	const data = buffer;
	buffer = '';

	try {
		fs.writeSync(descriptor, data);
	} catch {
		// A full disk must not turn every log call into a crash.
	}
};

/**
 * Start logging to a file. Workers append to the file their parent opened; whole lines are
 * written at once, so lines of different processes never mix.
 * @param {string} file
 * @param {string} [prefix] Marks the lines of a worker.
 */
const open = (file, prefix = '') => {
	close();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	descriptor = fs.openSync(file, 'a');
	filePath = file;
	linePrefix = prefix;
};

const close = () => {
	flush();
	if (descriptor !== null)
		fs.closeSync(descriptor);

	descriptor = null;
};

const timestamp = () => new Date().toTimeString().slice(0, 8);

const append = (level, message) => {
	const label = level === 'info' ? '' : level === 'error' ? 'ERROR ' : 'WARN ';
	buffer += `[${timestamp()}] ${linePrefix}${label}${message}\n`;

	if (buffer.length >= FLUSH_SIZE)
		flush();
	else
		flushTimer ??= setTimeout(flush, FLUSH_DELAY).unref();
};

const write = (...parameters) => {
	const text = util.format(...parameters);
	const level = classify(text);
	const message = text.replace(/^WARNING: /, ''); // Lines carry their own label.
	append(level, message);

	for (const listener of listeners)
		listener({ level, message, parameters, reported: REPORTED_PATTERNS.some(p => p.test(message)) });
};

const timeLog = () => {
	markTimer = Date.now();
};

const timeEnd = (label, ...params) => {
	write(label + ' (%dms)', ...params, Date.now() - markTimer);
};

process.on('exit', flush);

module.exports = {
	// Same functions as src/js/log.js.
	write,
	timeLog,
	timeEnd,
	openRuntimeLog: () => {},

	// Additions for the CLI.
	open,
	close,
	flush,
	append,
	classify,
	subscribe: listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	get file() { return filePath; }
};
