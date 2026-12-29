// The questions of interactive mode: answers, tabs and key handling. No drawing and no terminal
// in here, so test/wizard.test.js can press keys on it directly. interactive.js draws it and
// loads the lists it asks for.
const { TERRAIN_DEFAULTS } = require('./export-terrain');
const { completePath } = require('./complete-path');
const { LOG_DAYS, DOWNLOAD_DAYS } = require('./cleanup');

const CONFIRM = Symbol('confirm');
const PAGE_SIZE = 10;

// Hints are short enough for a window of 80 columns.
// needs: does nothing without at least one of these. indent: shown as part of the item above.
const TERRAIN_ITEMS = [
	{ value: 'wmo', label: 'Buildings (WMO)', hint: 'OBJ: houses, castles, caves, bridges' },
	{ value: 'wmoSets', label: 'Doodad sets', hint: 'OBJ + CSV: furniture and props inside Buildings', needs: ['wmo'], indent: 2 },
	{ value: 'm2', label: 'Objects (M2)', hint: 'OBJ: trees, rocks, fences and other smaller models' },
	{ value: 'collision', label: 'Collision', hint: 'PHYS.OBJ: the solid parts of Buildings and Objects', needs: ['wmo', 'm2'] },
	{ value: 'placements', label: 'Placement lists', hint: 'CSV: where Buildings and Objects stand on each tile', needs: ['wmo', 'm2'] },
	{ value: 'foliage', label: 'Foliage', hint: 'OBJ: grass and small plants scattered on the ground' },
	{ value: 'liquids', label: 'Liquids', hint: 'JSON: water, lava and slime of tiles and buildings' },
	{ value: 'holes', label: 'Terrain holes', hint: 'leaves openings in the ground, as for cave entrances' }
];

// Just the ground. The command line has its own defaults, which include the models.
const TERRAIN_TICKED = ['holes'];

const simplify = text => text.toLowerCase().replace(/\s/g, '');

// Explorer's "Copy as path" adds quotes, and completing a folder a separator. Roots keep theirs.
const cleanPath = text => text.trim().replace(/^"(.*)"$/, '$1').replace(/(?<=[^\\/:])[\\/]+$/, '');

const listNames = names => names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');

/**
 * A question is a 'radio' (one answer), 'tick' (several) or 'text'.
 * value: the answer. confirmed: the user, now or in an earlier run, gave it.
 */
const CLEANUP_NOTE = `Logs older than ${LOG_DAYS} days, and downloaded game files not used for ${DOWNLOAD_DAYS} days. Exports and settings are never touched.`;

const createQuestions = (regions, checkPath) => ({
	source: {
		tab: 'source', type: 'radio', label: 'Where are the game files?',
		items: [
			{ value: 'local', label: 'Local (on this computer)', hint: 'an install of World of Warcraft' },
			{ value: 'remote', label: 'Remote (download)', hint: 'from Blizzard\'s CDN servers' }
		]
	},
	localPath: {
		tab: 'source', type: 'text', label: 'World of Warcraft folder', value: '', check: checkPath, valid: 'World of Warcraft found. Press Enter.',
		isShown: answers => answers.source === 'local'
	},
	region: {
		tab: 'source', type: 'radio', label: 'Which region?', value: 'us', items: regions.map(e => ({ value: e.tag, label: e.name, hint: e.tag })),
		isShown: answers => answers.source === 'remote'
	},
	build: { tab: 'build', type: 'radio', label: 'Which build?', list: 'builds', items: [], filterable: true },
	content: {
		tab: 'content', type: 'tick', label: 'What do you want to export?', value: [],
		items: [
			{ value: 'terrain', label: 'Terrain', hint: 'map tiles with their buildings and objects' },
			{ value: 'tables', label: 'Tables', hint: 'game data (DB2)' }
		]
	},
	maps: { tab: 'maps', type: 'tick', label: 'Which maps?', list: 'contents', items: [], value: [], filterable: true },
	terrain: {
		tab: 'terrain', type: 'tick', label: 'What should the terrain include?',
		note: 'The ground itself is always exported, as one OBJ per tile.',
		items: TERRAIN_ITEMS,
		value: TERRAIN_TICKED,
		canBeEmpty: true
	},
	tables: { tab: 'tables', type: 'tick', label: 'Which tables?', list: 'contents', items: [], value: [], filterable: true },
	locales: { tab: 'tables', type: 'tick', label: 'Which languages?', list: 'contents', items: [], value: ['enUS'], filterable: true },
	format: {
		tab: 'tables', type: 'radio', label: 'Which format?', value: 'csv',
		items: [{ value: 'csv', label: 'CSV' }, { value: 'lua', label: 'Lua', hint: 'CSV text in a Lua string' }]
	},
	out: {
		tab: 'output', type: 'text', label: 'Export folder', value: '',
		check: value => value === '' ? 'Enter a folder' : null
	},
	existing: {
		tab: 'output', type: 'radio', label: 'What about files that already exist?', value: 'overwrite',
		items: [{ value: 'overwrite', label: 'Overwrite them' }, { value: 'skip', label: 'Keep them', hint: 'continue an earlier export' }]
	},
	cleanup: {
		tab: 'cleanup', type: 'radio', label: 'Delete old files of this tool after the export?', value: 'yes', note: CLEANUP_NOTE,
		items: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No', hint: 'they take up more space over time' }]
	}
});

const TABS = [
	{ id: 'source', label: 'Source' },
	{ id: 'build', label: 'Build' },
	{ id: 'content', label: 'Content' },
	{ id: 'maps', label: 'Maps', content: 'terrain' },
	{ id: 'tables', label: 'Tables', content: 'tables' },
	{ id: 'terrain', label: 'Terrain', content: 'terrain' },
	{ id: 'output', label: 'Output' },
	{ id: 'cleanup', label: 'Clean-up' },
	{ id: 'export', label: 'Export' }
];

class Wizard {
	/**
	 * @param {object} options
	 * @param {Array<{tag: string, name: string}>} options.regions
	 * @param {Array<{value: string, label: string}>} options.locales
	 * @param {object} [options.previous] What getAnswers() returned last time.
	 * @param {function(string): string|null} [options.checkPath] Says what is wrong with a game folder.
	 * @param {function(string): string[]} [options.listFolders] See complete-path.js.
	 */
	constructor({ regions, locales, previous = {}, checkPath = () => null, listFolders }) {
		this.questions = createQuestions(regions, checkPath);
		this.localeNames = new Map(locales.map(({ value, label }) => [value, label]));
		this.lists = { builds: { status: 'waiting' }, contents: { status: 'waiting' } };
		this.listFolders = listFolders;
		this.lastItem = null; // Where Tab goes back to from Confirm.
		this.suggestions = []; // Folders that the typed path could be.
		this.message = null;
		this.outcome = null; // 'export' once the user starts it.
		this.tab = TABS[0].id;
		this.questionIndex = 0;
		this.cursor = 0;
		this.filter = '';

		for (const [id, question] of Object.entries(this.questions)) {
			question.id = id;
			question.confirmed = false;
			this.#restore(question, previous[id]);
		}

		this.#enterTab(this.tab);
	}

	#restore(question, value) {
		if (value === undefined || value === null)
			return;

		if (question.type === 'tick' && !Array.isArray(value))
			return;

		// Lists that are still to be loaded are checked once they arrive.
		if (!question.list && question.type !== 'text') {
			const known = question.items.map(item => item.value);
			if (question.type === 'tick')
				value = value.filter(e => known.includes(e));
			else if (!known.includes(value))
				return;
		}

		question.value = value;
		question.confirmed = true;
	}

	// Answers

	get answers() {
		return Object.fromEntries(Object.entries(this.questions).map(([id, { value }]) => [id, value]));
	}

	/**
	 * The answers to remember for next time: only those the user gave.
	 */
	getAnswers() {
		return Object.fromEntries(Object.values(this.questions)
			.filter(question => question.confirmed)
			.map(({ id, value }) => [id, value]));
	}

	/**
	 * What is wrong with an answer, or null.
	 */
	#getProblem(question) {
		const { type, value, list, items } = question;
		if (type === 'text')
			return question.check(value);

		if (list && this.lists[list].status !== 'ready')
			return { waiting: 'Needs an earlier answer', loading: 'Still loading', error: 'Could not be loaded' }[this.lists[list].status];

		if (type === 'tick')
			return value.length > 0 || question.canBeEmpty ? null : 'Tick at least one';

		return items.some(item => item.value === value) ? null : 'Choose one';
	}

	getVisibleTabs() {
		const { content } = this.answers;
		return TABS.filter(tab => !tab.content || content.includes(tab.content));
	}

	getQuestions(tab = this.tab) {
		const { answers } = this;
		return Object.values(this.questions).filter(question => question.tab === tab && (question.isShown?.(answers) ?? true));
	}

	isAnswered(tab) {
		const questions = this.getQuestions(tab);
		return questions.length > 0 && questions.every(question => question.confirmed && this.#getProblem(question) === null);
	}

	/**
	 * @returns {Array<{tab: string, label: string, problem: string}>} What stops the export.
	 */
	getMissing() {
		return this.getVisibleTabs().flatMap(tab => this.getQuestions(tab.id).map(question => ({
			tab: tab.label,
			label: question.label,
			// Nothing can be listed before the source is settled.
			problem: this.#getProblem(question) ?? (tab.id === 'source' && !question.confirmed ? 'Not answered' : null)
		}))).filter(e => e.problem !== null);
	}

	/**
	 * Only valid once getMissing() is empty.
	 * @returns {import('./job').ExportOptions}
	 */
	getExportOptions() {
		const { answers } = this;
		const build = this.getBuild();
		const hasTerrain = answers.content.includes('terrain');
		const hasTables = answers.content.includes('tables');

		// Leave the version out if the product is enough, so a saved command survives updates.
		const isUnique = this.questions.build.items.filter(item => item.build.product === build.product).length === 1;

		return {
			source: answers.source,
			localPath: answers.source === 'local' ? cleanPath(answers.localPath) : undefined,
			region: answers.source === 'remote' ? answers.region : undefined,
			build: undefined,
			product: build.product,
			version: isUnique ? undefined : build.version,
			maps: hasTerrain ? answers.maps : [],
			tiles: [],
			terrain: Object.fromEntries(Object.keys(TERRAIN_DEFAULTS).map(key => [key, answers.terrain.includes(key)])),
			tables: hasTables ? answers.tables : [],
			locales: hasTables ? answers.locales : ['enUS'],
			format: answers.format,
			out: cleanPath(answers.out),
			skipExisting: answers.existing === 'skip',
			jobs: undefined,
			clean: answers.cleanup === 'yes'
		};
	}

	getBuild() {
		return this.questions.build.items.find(item => item.value === this.answers.build)?.build;
	}

	/**
	 * How many tiles the chosen maps have.
	 */
	countTiles() {
		const { items, value } = this.questions.maps;
		return items.filter(item => value.includes(item.value)).reduce((sum, item) => sum + item.tiles, 0);
	}

	// Lists that depend on other answers

	/**
	 * The source to list builds of, or null if not known yet.
	 */
	getBuildsRequest() {
		if (this.getQuestions('source').some(question => !question.confirmed || this.#getProblem(question) !== null))
			return null;

		const { source, localPath, region } = this.answers;
		return source === 'local' ? { source, localPath } : { source, region };
	}

	/**
	 * The build to list maps and tables of, or null if not known yet.
	 */
	getContentsRequest() {
		const source = this.getBuildsRequest();
		const build = this.lists.builds.status === 'ready' && this.questions.build.confirmed ? this.getBuild() : undefined;
		return source && build ? { ...source, product: build.product, version: build.version } : null;
	}

	/**
	 * @param {'builds'|'contents'} list
	 * @param {{status: 'waiting'|'loading'|'error', progress?: string, error?: string}} state
	 */
	setListState(list, state) {
		this.lists[list] = state;
	}

	/**
	 * @param {string} text What there is to delete now.
	 */
	setCleanupSize(text) {
		this.questions.cleanup.note = `${CLEANUP_NOTE} ${text}`;
	}

	/**
	 * @param {Array<{product: string, version: string, label: string}>} builds
	 */
	setBuilds(builds) {
		const question = this.questions.build;
		const previous = question.value;
		question.items = builds.map(build => ({ value: `${build.product} ${build.version}`, label: build.label, hint: build.product, build }));
		this.lists.builds = { status: 'ready' };

		if (previous !== undefined && !question.items.some(item => item.value === previous)) {
			const [product] = previous.split(' ');
			const updated = question.items.filter(item => item.build.product === product);
			if (updated.length === 1) {
				question.value = updated[0].value;
				this.message = `Build ${previous} is now ${updated[0].build.version}.`;
			} else {
				question.value = undefined;
				question.confirmed = false;
				this.message = `Build ${previous} is not available here.`;
			}
		}

		this.#listChanged(question);
	}

	/**
	 * @param {{maps: Array<{id: number, name: string, directory: string, tiles: number}>, tables: string[], locales: Array<{locale: string, installed: boolean}>}} contents
	 */
	setContents({ maps, tables, locales }) {
		this.lists.contents = { status: 'ready' };

		this.#setItems(this.questions.maps, maps.filter(map => map.tiles > 0).map(map => ({
			value: String(map.id),
			label: map.name,
			hint: `mapID ${map.id}, ${map.tiles} ${map.tiles === 1 ? 'tile' : 'tiles'}, folder ${map.directory}`,
			search: `${map.name} ${map.directory} ${map.id}`,
			tiles: map.tiles
		})), id => maps.find(map => String(map.id) === id)?.name ?? this.questions.maps.names?.get(id) ?? id);

		this.#setItems(this.questions.tables, tables.map(name => ({ value: name, label: name })), name => name);

		// The app downloads what an installation lacks, so every language can be chosen.
		const isLocal = this.answers.source === 'local';
		const getName = locale => this.localeNames.get(locale) ?? locale;
		this.#setItems(this.questions.locales, [...locales]
			.sort((a, b) => isLocal ? b.installed - a.installed : 0)
			.map(({ locale, installed }) => ({
				value: locale,
				label: getName(locale),
				hint: isLocal ? installed ? 'installed' : 'will be downloaded' : undefined
			})), getName);
	}

	#setItems(question, items, getName) {
		const known = new Set(items.map(item => item.value));
		const removed = question.value.filter(value => !known.has(value));

		if (removed.length > 0) {
			const note = `Not in this build, so no longer ticked: ${listNames(removed.map(getName))}.`;
			this.message = this.message ? `${this.message} ${note}` : note;
			question.value = question.value.filter(value => known.has(value));
			question.confirmed &&= question.value.length > 0;
		}

		question.items = items;
		question.names = new Map(items.map(item => [item.value, item.label]));
		this.#listChanged(question);
	}

	#listChanged(question) {
		if (question === this.question)
			this.#resetCursor();
	}

	// Position

	get question() {
		return this.getQuestions()[this.questionIndex];
	}

	/**
	 * The lines of the current list, after filtering. Tick lists end with CONFIRM.
	 */
	getRows() {
		const { question } = this;
		if (!question || question.type === 'text' || (question.list && this.lists[question.list].status !== 'ready'))
			return [];

		const filter = simplify(this.filter);
		const items = question.items.filter(item => simplify(item.search ?? `${item.label} ${item.hint ?? ''}`).includes(filter));
		return question.type === 'tick' ? [...items, CONFIRM] : items;
	}

	#enterTab(tab, index) {
		this.tab = tab;
		const questions = this.getQuestions();
		const firstOpen = questions.findIndex(question => !question.confirmed || this.#getProblem(question) !== null);
		this.#enterQuestion(index ?? Math.max(0, firstOpen));
	}

	#enterQuestion(index) {
		this.questionIndex = index;
		this.filter = '';
		this.#resetCursor();
	}

	#resetCursor() {
		const { question } = this;
		if (question?.type === 'text') {
			this.cursor = question.value.length;
			return;
		}

		const position = question?.type === 'radio' ? this.getRows().findIndex(item => item.value === question.value) : 0;
		this.cursor = Math.max(0, position);
	}

	#moveTab(step) {
		const tabs = this.getVisibleTabs();
		const next = tabs[tabs.findIndex(tab => tab.id === this.tab) + step];
		if (next)
			this.#enterTab(next.id);
	}

	#next() {
		this.question.confirmed = true;
		if (this.questionIndex + 1 < this.getQuestions().length)
			this.#enterQuestion(this.questionIndex + 1);
		else
			this.#moveTab(1);
	}

	#previous() {
		if (this.questionIndex > 0)
			this.#enterQuestion(this.questionIndex - 1);
		else
			this.#moveTab(-1);
	}

	// Keys

	/**
	 * @param {{name?: string, sequence?: string, ctrl?: boolean, meta?: boolean, shift?: boolean}} key As Node's readline reports it.
	 */
	press(key) {
		this.message = null;
		this.suggestions = [];

		if (key.name === 'tab' && !key.shift && this.question?.type === 'text')
			return this.#completePath();

		if (key.name === 'tab' && !key.shift && this.question?.type === 'tick' && this.getRows().length > 0)
			return this.#toggleConfirm();

		if (key.name === 'tab')
			return this.#moveTab(key.shift ? -1 : 1);

		if (key.name === 'escape') {
			if (this.filter === '')
				this.#previous();
			else
				this.#setFilter('');

			return;
		}

		if (this.question?.type === 'text')
			return this.#pressInText(key);

		if (key.name === 'left')
			return this.#moveTab(-1);

		if (key.name === 'right')
			return this.#moveTab(1);

		if (this.tab === 'export')
			return this.#pressOnExport(key);

		this.#pressInList(key);
	}

	#pressOnExport({ name }) {
		if (name !== 'return' && name !== 'enter')
			return;

		const [missing] = this.getMissing();
		if (missing)
			this.message = `${missing.tab} needs an answer first.`;
		else
			this.outcome = 'export';
	}

	/**
	 * Go from a tick list to its Confirm, or back to the same item.
	 */
	#toggleConfirm() {
		const rows = this.getRows();
		if (rows[this.cursor] === CONFIRM) {
			this.cursor = Math.max(0, rows.indexOf(this.lastItem));
		} else {
			this.lastItem = rows[this.cursor];
			this.cursor = rows.length - 1;
		}
	}

	#pressInList(key) {
		const rows = this.getRows();
		if (rows[this.cursor] !== CONFIRM)
			this.lastItem = rows[this.cursor];

		const move = position => this.cursor = Math.max(0, Math.min(rows.length - 1, position));

		switch (key.name) {
			case 'up': return move(this.cursor === 0 ? rows.length - 1 : this.cursor - 1);
			case 'down': return move(this.cursor >= rows.length - 1 ? 0 : this.cursor + 1);
			case 'pageup': return move(this.cursor - PAGE_SIZE);
			case 'pagedown': return move(this.cursor + PAGE_SIZE);
			case 'home': return move(0);
			case 'end': return move(rows.length - 1);
			case 'return':
			case 'enter': return this.#choose(rows[this.cursor]);
			case 'space': return rows[this.cursor] === CONFIRM ? undefined : this.#choose(rows[this.cursor]);
			case 'backspace': return this.#setFilter(this.filter.slice(0, -1));
			case 'delete': return this.#untickAll();
		}

		const text = this.#getTypedText(key);
		if (text && this.question.filterable && rows.length > 0)
			this.#setFilter(this.filter + text);
	}

	#choose(row) {
		const { question } = this;
		if (row === undefined)
			return;

		if (question.type === 'radio') {
			question.value = row.value;
			this.#next();
		} else if (row === CONFIRM) {
			this.message = this.#getProblem(question);
			if (this.message === null)
				this.#next();
		} else {
			this.#toggle(question, row);
		}
	}

	/**
	 * Tick or untick an item, along with what it needs or what needs it.
	 */
	#toggle(question, { value, needs = [] }) {
		const before = question.value;
		const isMet = (item, ticked) => !item.needs || item.needs.some(need => ticked.includes(need));

		if (before.includes(value)) {
			const ticked = before.filter(e => e !== value);
			question.value = ticked.filter(e => isMet(question.items.find(item => item.value === e), ticked));
		} else {
			question.value = [...before, value, ...isMet({ needs }, before) || needs.length === 0 ? [] : needs];
		}

		const others = (from, to) => question.items.filter(item => item.value !== value && from.includes(item.value) && !to.includes(item.value)).map(item => item.label);
		const added = others(question.value, before);
		const removed = others(before, question.value);
		if (added.length > 0)
			this.message = `Also ticked, as it is needed: ${added.join(', ')}.`;
		else if (removed.length > 0)
			this.message = `Also unticked, as it needs this: ${removed.join(', ')}.`;
	}

	/**
	 * Untick every item of a tick list, also those that the filter hides.
	 */
	#untickAll() {
		const { question } = this;
		if (question.type !== 'tick' || this.getRows().length === 0 || question.value.length === 0)
			return;

		this.message = `Unticked all ${question.value.length}.`;
		question.value = [];
	}

	#setFilter(filter) {
		const current = this.getRows()[this.cursor];
		this.filter = filter;
		this.cursor = Math.max(0, this.getRows().indexOf(current === CONFIRM ? undefined : current));
	}

	#getTypedText({ sequence, ctrl, meta }) {
		return !ctrl && !meta && sequence && !/[\x00-\x1f\x7f]/.test(sequence) ? sequence : '';
	}

	/**
	 * Complete the folder before the text cursor.
	 */
	#completePath() {
		const { question } = this;
		const before = question.value.slice(0, this.cursor).replace(/^\s*"?/, '');
		const { text, matches } = completePath(before, this.listFolders);
		if (matches.length === 0) {
			this.message = 'No folder starts like that.';
			return;
		}

		let after = question.value.slice(this.cursor).replace(/"\s*$/, '');
		if (/[\\/]$/.test(text))
			after = after.replace(/^[\\/]/, '');

		if (text + after !== question.value) {
			question.value = text + after;
			question.confirmed = false;
		}

		this.cursor = text.length;
		if (matches.length > 1)
			this.suggestions = matches;

		if (question.valid && question.check(cleanPath(question.value)) === null)
			this.message = question.valid;
	}

	#pressInText(key) {
		const { question } = this;
		const { value } = question;
		const edit = (text, cursor) => {
			question.value = text;
			question.confirmed = false;
			this.cursor = cursor;
		};

		switch (key.name) {
			case 'up': return this.#moveTab(-1);
			case 'down': return this.#moveTab(1);
			case 'left': return this.cursor = Math.max(0, this.cursor - 1);
			case 'right': return this.cursor = Math.min(value.length, this.cursor + 1);
			case 'home': return this.cursor = 0;
			case 'end': return this.cursor = value.length;
			case 'backspace': return this.cursor > 0 && edit(value.slice(0, this.cursor - 1) + value.slice(this.cursor), this.cursor - 1);
			case 'delete': return this.cursor < value.length && edit(value.slice(0, this.cursor) + value.slice(this.cursor + 1), this.cursor);
			case 'return':
			case 'enter':
				question.value = cleanPath(value);
				this.cursor = question.value.length;
				this.message = this.#getProblem(question);
				return this.message === null && this.#next();
		}

		const text = this.#getTypedText(key);
		if (text)
			edit(value.slice(0, this.cursor) + text + value.slice(this.cursor), this.cursor + text.length);
	}
}

module.exports = { Wizard, CONFIRM };
