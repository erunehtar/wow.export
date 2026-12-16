// Console output. Progress and messages go to stderr; results go to stdout so they can be piped.
const { styleText, stripVTControlCharacters } = require('util');
const log = require('./log');

const REDRAW_INTERVAL = 100;
const BAR_WIDTH = 24;
const RATE_SAMPLES = 40;
const ESTIMATE_FROM = 0.05; // Part of the work to finish before guessing how long the rest takes.
const ESTIMATE_INTERVAL = 950; // Just under the one second between regular redraws.

const LEVELS = { error: 0, warning: 1, info: 2, detail: 3 };

const LABELS = {
	error: ['red', 'ERROR '],
	warning: ['yellow', 'WARN  '],
	success: ['green', ''],
	info: [null, ''],
	detail: ['dim', '']
};

const formatDuration = ms => {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60)
		return `${seconds}s`;

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60)
		return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;

	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
};

const formatSize = bytes => {
	const megabytes = bytes / 1024 ** 2;
	return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : megabytes >= 10 ? `${Math.round(megabytes)} MB` : `${megabytes.toFixed(1)} MB`;
};

const pluralize = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

const truncate = (text, width) => text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text;

class ConsoleUI {
	/**
	 * @param {object} [options]
	 * @param {NodeJS.WriteStream} [options.stream]
	 * @param {boolean} [options.color] Default: if the stream is a terminal and NO_COLOR is not set.
	 * @param {boolean} [options.verbose] Also show the app's own log lines.
	 * @param {boolean} [options.quiet] Only show warnings and errors.
	 */
	constructor({ stream = process.stderr, color, verbose = false, quiet = false } = {}) {
		this.stream = stream;
		this.isTerminal = Boolean(stream.isTTY) && process.env.TERM !== 'dumb';
		this.color = this.isTerminal && (color ?? !process.env.NO_COLOR);
		this.verbose = verbose;
		this.threshold = verbose ? LEVELS.detail : quiet ? LEVELS.warning : LEVELS.info;

		this.liveLines = 0;
		this.phase = null;
		this.tasks = null;
		this.shownWarnings = new Set();

		this.unsubscribe = log.subscribe(entry => this.showLogEntry(entry));
	}

	style(format, text) {
		return this.color && format ? styleText(format, text, { validateStream: false }) : text;
	}

	/**
	 * Print a line above the progress display and add it to the log file.
	 * @param {'error'|'warning'|'success'|'info'|'detail'} level
	 */
	message(level, text) {
		log.append(level === 'error' || level === 'warning' ? level : 'info', text);
		this.#print(level, text);
	}

	error(text) { this.message('error', text); }
	warn(text) { this.message('warning', text); }
	info(text) { this.message('info', text); }
	success(text) { this.message('success', text); }

	#print(level, text) {
		if ((LEVELS[level] ?? LEVELS.info) > this.threshold)
			return;

		const [format, label] = LABELS[level];
		const time = this.style('dim', new Date().toTimeString().slice(0, 8));
		this.#clear();
		this.stream.write(`${time} ${this.style(format, label + text)}\n`);
		this.#draw();
	}

	/**
	 * Show a line of the app's log, of this process or a worker, if it is worth it.
	 */
	showLogEntry({ level, message, reported }) {
		if (this.verbose)
			return this.#print(level === 'info' ? 'detail' : level, message);

		// The same file can fail for many tiles; once is enough on screen.
		if (level === 'info' || reported || this.shownWarnings.has(message))
			return;

		this.shownWarnings.add(message);
		this.#print(level, message);
	}

	/**
	 * Show what is being prepared, before there is anything to count.
	 * @param {string|null} text
	 */
	setPhase(text) {
		if (text === this.phase)
			return;

		this.phase = text;
		if (text !== null && !this.isTerminal)
			this.#print('info', text);
		else
			this.#scheduleDraw();
	}

	/**
	 * Start counting tasks.
	 * @param {number} total
	 * @param {string} unit
	 */
	startTasks(total, unit) {
		this.phase = null;
		this.tasks = { total, unit, done: 0, failed: 0, stopping: false, active: new Map(), finishTimes: [], estimate: null, estimatedAt: 0 };
		this.redrawTimer = this.isTerminal ? setInterval(() => this.#redraw(), 1000).unref() : null;
		this.#scheduleDraw();
	}

	/**
	 * Show what a worker is doing.
	 * @param {*} slot Identifies the worker.
	 * @param {string|null} text
	 */
	setActivity(slot, text) {
		if (!this.tasks)
			return;

		if (text === null)
			this.tasks.active.delete(slot);
		else
			this.tasks.active.set(slot, text);

		this.#scheduleDraw();
	}

	finishTask(name, failed) {
		const { tasks } = this;
		tasks.done++;
		if (failed)
			tasks.failed++;

		tasks.finishTimes.push(Date.now());
		if (tasks.finishTimes.length > RATE_SAMPLES)
			tasks.finishTimes.shift();

		if (!this.isTerminal)
			this.#print('info', `[${tasks.done}/${tasks.total}] ${name}${failed ? ' failed' : ''}`);
		else
			this.#scheduleDraw();
	}

	setStopping() {
		if (this.tasks)
			this.tasks.stopping = true;

		this.#scheduleDraw();
	}

	endTasks() {
		clearInterval(this.redrawTimer);
		this.#clear();
		this.tasks = null;
		this.phase = null;
	}

	/**
	 * Measured from the first finished task, so the time it took to get going does not count.
	 * Changes once per second at most: following every redraw makes it jump too much to read.
	 */
	#estimateTimeLeft() {
		const { tasks } = this;
		const now = Date.now();
		if (tasks.estimate === null || now - tasks.estimatedAt >= ESTIMATE_INTERVAL) {
			const average = (now - tasks.finishTimes[0]) / (tasks.finishTimes.length - 1);
			tasks.estimate = `about ${formatDuration(average * (tasks.total - tasks.done))} left`;
			tasks.estimatedAt = now;
		}

		return tasks.estimate;
	}

	#formatProgress() {
		const { total, unit, done, failed, stopping, finishTimes } = this.tasks;
		const filled = total === 0 ? BAR_WIDTH : Math.floor(done / total * BAR_WIDTH);
		const bar = this.style('green', '█'.repeat(filled)) + this.style('dim', '░'.repeat(BAR_WIDTH - filled));
		const parts = [`${bar} ${done}/${total} ${unit}`, `${total === 0 ? 100 : Math.floor(done / total * 100)}%`];

		if (stopping) {
			parts.push(this.style('yellow', 'stopping'));
		} else if (finishTimes.length > 1 && done >= total * ESTIMATE_FROM && done < total) {
			parts.push(this.#estimateTimeLeft());
		}

		if (failed > 0)
			parts.push(this.style('red', `${failed} failed`));

		return parts.join('  ');
	}

	#getLiveLines() {
		const width = (this.stream.columns || 80) - 1;
		if (this.phase !== null)
			return [this.style('dim', truncate(this.phase, width))];

		if (this.tasks === null)
			return [];

		const lines = [...this.tasks.active.values()]
			.slice(0, Math.max(1, (this.stream.rows || 24) - 3))
			.map(text => this.style('dim', truncate(`  ${text}`, width)));

		const progress = this.#formatProgress();
		const plain = stripVTControlCharacters(progress);
		return [plain.length > width ? truncate(plain, width) : progress, ...lines];
	}

	#scheduleDraw() {
		if (this.isTerminal)
			this.drawTimer ??= setTimeout(() => this.#redraw(), REDRAW_INTERVAL).unref();
	}

	#redraw() {
		clearTimeout(this.drawTimer);
		this.drawTimer = null;
		this.#clear();
		this.#draw();
	}

	#clear() {
		if (this.liveLines > 0)
			this.stream.write(`\x1b[${this.liveLines}A\x1b[0J`);

		this.liveLines = 0;
	}

	#draw() {
		if (!this.isTerminal || this.threshold < LEVELS.info)
			return;

		const lines = this.#getLiveLines();
		if (lines.length > 0)
			this.stream.write(lines.join('\n') + '\n');

		this.liveLines = lines.length;
	}

	close() {
		if (this.tasks || this.phase !== null)
			this.endTasks();

		clearTimeout(this.drawTimer);
		this.unsubscribe();
	}
}

/**
 * Lay out rows as aligned columns.
 * @param {string[][]} rows
 */
const formatTable = rows => {
	const widths = [];
	for (const row of rows)
		row.forEach((cell, i) => widths[i] = Math.max(widths[i] ?? 0, String(cell).length));

	return rows.map(row => row.map((cell, i) => i === row.length - 1 ? cell : String(cell).padEnd(widths[i])).join('  ')).join('\n');
};

module.exports = { ConsoleUI, formatDuration, formatSize, formatTable, pluralize };
