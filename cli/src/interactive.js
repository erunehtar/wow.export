// Interactive mode: shows the wizard in the terminal and loads the lists it needs.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const atomic = require('./atomic');
const host = require('./host');
const log = require('./log');
const session = require('./session');
const { ANSWERS_FILE } = require('./paths');
const { toArguments, formatCommand } = require('./options');
const { Wizard } = require('./wizard-state');
const { findOldFiles } = require('./cleanup');
const { pluralize, formatSize } = require('./ui');
const { listFolders } = require('./complete-path');
const { draw } = require('./wizard-view');

const SCRIPT = path.join(__dirname, '..', 'wow.export-cli.js');
const HIDE_CURSOR = '\x1b[?25l';

const REQUEST_FLAGS = {
	source: '--source',
	localPath: '--local-path',
	region: '--region',
	product: '--product',
	version: '--version'
};

/**
 * Run a list command in a process of its own. That keeps the keys responsive while a build loads.
 * @param {'builds'|'contents'} command
 * @param {object} request
 * @param {{onProgress: function(string), signal: AbortSignal}} options
 */
const runList = (command, request, { onProgress, signal }) => new Promise((resolve, reject) => {
	const args = Object.entries(request).flatMap(([key, value]) => [REQUEST_FLAGS[key], value]);
	const child = spawn(process.execPath, [SCRIPT, command, '--json', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal });

	let stdout = '';
	let partialLine = '';
	let error = null;

	child.stdout.setEncoding('utf8').on('data', data => stdout += data);
	child.stderr.setEncoding('utf8').on('data', data => {
		const lines = (partialLine + data).split(/\r?\n/);
		partialLine = lines.pop();

		for (const line of lines) {
			const text = line.replace(/^\d\d:\d\d:\d\d /, '');
			if (text.startsWith('ERROR '))
				error ??= text.slice('ERROR '.length);
			else if (text.startsWith('WARN '))
				log.append('warning', text.replace(/^WARN +/, ''));
			else
				onProgress(text);
		}
	});

	child.on('error', reject);
	child.on('close', code => {
		if (code !== 0)
			return reject(new Error(error ?? `Loading stopped with code ${code}`));

		try {
			resolve(JSON.parse(stdout));
		} catch (e) {
			reject(e);
		}
	});
});

/**
 * Keeps the lists of a wizard in line with its answers.
 */
class ListLoader {
	#current = { builds: null, contents: null };

	/**
	 * @param {Wizard} wizard
	 * @param {function()} onChange Called when a list changes by itself.
	 * @param {typeof runList} [run]
	 */
	constructor(wizard, onChange, run = runList) {
		this.wizard = wizard;
		this.onChange = onChange;
		this.run = run;
	}

	/**
	 * Call after every key press.
	 */
	update() {
		this.#load('builds', this.wizard.getBuildsRequest(), builds => this.wizard.setBuilds(builds));
		this.#load('contents', this.wizard.getContentsRequest(), contents => this.wizard.setContents(contents));
	}

	#load(list, request, apply) {
		const key = request && JSON.stringify(request);
		const current = this.#current[list];
		if (key === (current?.key ?? null))
			return;

		current?.controller.abort();
		if (key === null) {
			this.#current[list] = null;
			this.wizard.setListState(list, { status: 'waiting' });
			return;
		}

		const controller = new AbortController();
		const { signal } = controller;
		this.#current[list] = { key, controller };
		this.wizard.setListState(list, { status: 'loading' });

		const change = apply => {
			if (signal.aborted)
				return;

			apply();
			this.update(); // With the builds known, the contents of one may be needed.
			this.onChange();
		};

		const setState = state => change(() => this.wizard.setListState(list, state));
		this.run(list, request, { signal, onProgress: progress => setState({ status: 'loading', progress }) }).then(
			result => change(() => apply(result)),
			error => setState({ status: 'error', error: error.message })
		);
	}

	stop() {
		for (const current of Object.values(this.#current))
			current?.controller.abort();
	}
}

const readPreviousAnswers = () => {
	try {
		return JSON.parse(fs.readFileSync(ANSWERS_FILE, 'utf8'));
	} catch {
		return {};
	}
};

const saveAnswers = async answers => {
	try {
		await atomic.writeFile(ANSWERS_FILE, JSON.stringify(answers, null, '\t'));
	} catch (e) {
		log.write('WARNING: Could not remember the answers: %s', e.message);
	}
};

const checkGameFolder = folder => {
	if (folder === '')
		return 'Enter a folder';

	return fs.existsSync(path.join(folder, '.build.info')) ? null : 'No World of Warcraft there: the folder must contain the file .build.info';
};

/**
 * Ask everything an export needs.
 * @param {object} [streams] For tests.
 * @returns {Promise<import('./job').ExportOptions|null>} null if the user quits.
 */
const askExportOptions = async ({ input = process.stdin, output = process.stderr, run } = {}) => {
	const { createPrompt, useEffect, useKeypress, useState } = await import('@inquirer/core');

	const regions = session.getRegions();
	const { names } = host.requireApp('casc/locale-flags');
	const locales = Object.entries(names).map(([value, label]) => ({ value, label }));
	const wizard = new Wizard({ regions, locales, previous: readPreviousAnswers(), checkPath: checkGameFolder, listFolders });

	let redraw = () => {};
	const loader = new ListLoader(wizard, () => redraw(), run);

	findOldFiles().then(files => {
		const bytes = files.reduce((sum, { size }) => sum + size, 0);
		wizard.setCleanupSize(files.length > 0 ? `Right now: ${pluralize(files.length, 'file')}, ${formatSize(bytes)}.` : 'Right now nothing is that old.');
		redraw();
	}).catch(e => log.write('WARNING: Could not look for old files: %s', e.message));

	const prompt = createPrompt((_config, done) => {
		const [, setFrame] = useState({});
		redraw = () => setFrame({});

		useEffect(() => {
			const onResize = () => redraw();
			output.on('resize', onResize);
			loader.update();
			redraw();
			return () => output.off('resize', onResize);
		}, []);

		useKeypress((key, readline) => {
			readline.clearLine(0); // The wizard keeps its own text.
			wizard.press(key);
			if (wizard.outcome !== null)
				return done(wizard.outcome);

			loader.update();
			redraw();
		});

		const lines = draw(wizard, { columns: output.columns, rows: output.rows, color: !process.env.NO_COLOR });
		return lines.join('\n') + HIDE_CURSOR;
	});

	try {
		await prompt({}, { input, output, clearPromptOnDone: true });
	} catch (e) {
		if (e.name === 'ExitPromptError')
			return null;

		throw e;
	} finally {
		loader.stop();
	}

	await saveAnswers(wizard.getAnswers());
	const options = wizard.getExportOptions();
	log.write('Same as: %s', formatCommand(toArguments(options)));
	return options;
};

module.exports = { askExportOptions, ListLoader };
