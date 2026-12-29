// Draws interactive mode as lines of text.
const { styleText } = require('util');
const { CONFIRM } = require('./wizard-state');
const { toArguments, formatCommand } = require('./options');
const { pluralize } = require('./ui');

// Lines around a list: tabs, question, filter, Confirm, message and key help.
const FIXED_ROWS = 16;

const HELP = {
	tick: '↑↓ move · Space/Enter tick · Del untick all · Tab Confirm · ←→ change tab',
	radio: '↑↓ move · Space/Enter choose · ←→ change tab',
	text: 'Tab auto-completes the path · Enter accept · ↑↓ change tab',
	export: 'Enter start · ←→ change tab'
};

const truncate = (text, width) => text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text;

const wrap = (text, width) => {
	const lines = [];
	let line = '';
	for (let word of text.split(' ')) {
		if (line !== '' && line.length + 1 + word.length > width) {
			lines.push(line);
			line = '';
		}

		while (word.length > width) {
			lines.push(word.slice(0, width));
			word = word.slice(width);
		}

		line = line === '' ? word : `${line} ${word}`;
	}

	return [...lines, line];
};

/**
 * The tab bar and its underline. On a narrow window only the tabs around the current one are shown.
 */
const drawTabs = (wizard, width, style) => {
	const tabs = wizard.getVisibleTabs().map(tab => {
		const answered = wizard.isAnswered(tab.id);
		return {
			current: tab.id === wizard.tab,
			answered,
			text: tab.id === 'export' ? tab.label : `[${answered ? '✓' : ' '}] ${tab.label}`
		};
	});

	const current = tabs.findIndex(tab => tab.current);
	const getWidth = (from, to) => tabs.slice(from, to).reduce((sum, tab) => sum + tab.text.length + 2, 0) - 2;
	let from = current;
	let to = current + 1;
	for (let grown = true; grown;) {
		grown = false;
		if (to < tabs.length && getWidth(from, to + 1) <= width - 6) {
			to++;
			grown = true;
		}

		if (from > 0 && getWidth(from - 1, to) <= width - 6) {
			from--;
			grown = true;
		}
	}

	const offset = 3 + (from === current ? 0 : getWidth(from, current) + 2);
	const bar = tabs.slice(from, to)
		.map(tab => style(tab.current ? ['bold', 'cyan'] : tab.answered ? 'green' : null, tab.text))
		.join('  ');

	return [
		` ${style(from > 0 ? null : 'dim', '←')} ${bar} ${style(to < tabs.length ? null : 'dim', '→')}`,
		' '.repeat(offset) + style('cyan', '─'.repeat(tabs[current].text.length))
	];
};

const describeValue = question => {
	if (question.type === 'text')
		return question.value;

	const label = value => question.items.find(item => item.value === value)?.label ?? value;
	return question.type === 'radio' ? label(question.value) : question.value.map(label).join(', ');
};

const drawList = (wizard, width, height, style) => {
	const { question, cursor } = wizard;
	const rows = wizard.getRows();
	const items = rows.filter(row => row !== CONFIRM);
	const lines = [];

	const visible = Math.max(3, height - FIXED_ROWS);
	const position = Math.min(cursor, items.length - 1);
	const start = Math.max(0, Math.min(position - Math.floor(visible / 2), items.length - visible));
	const shown = items.slice(start, start + visible);

	if (question.filterable)
		lines.push(`  Filter: ${wizard.filter === '' ? style('dim', 'type to filter') : truncate(wizard.filter, width - 12) + '_'}`, '');

	if (items.length === 0)
		lines.push(style('dim', '  No matches'));

	// Short lists that explain their items do so in a column.
	const labelWidth = question.filterable ? 0 : Math.max(...items.map(item => item.label.length + (item.indent ?? 0)));

	for (const item of shown) {
		const isCurrent = rows[cursor] === item;
		const isChosen = question.type === 'tick' ? question.value.includes(item.value) : question.value === item.value;
		const box = question.type === 'tick' ? `[${isChosen ? 'x' : ' '}]` : `(${isChosen ? '•' : ' '})`;
		const indent = ' '.repeat(item.indent ?? 0);
		const room = width - 6 - indent.length;
		const label = truncate(item.hint ? item.label.padEnd(labelWidth - indent.length) : item.label, room);
		const hint = item.hint && room - 2 - label.length > 8 ? truncate(`  ${item.hint}`, room - label.length) : '';
		lines.push(`${style('cyan', isCurrent ? '>' : ' ')} ${indent}${style(isChosen ? 'green' : null, box)} ${style(isCurrent ? 'cyan' : null, label)}${style('dim', hint)}`);
	}

	if (items.length > visible)
		lines.push(style('dim', `  ${start + 1}-${start + shown.length} of ${items.length}`));

	if (question.type === 'tick') {
		const isCurrent = rows[cursor] === CONFIRM;
		lines.push('', `${style('cyan', isCurrent ? '>' : ' ')} ${style(isCurrent ? ['bold', 'cyan'] : 'bold', 'Confirm')} ${style('dim', `(${question.value.length} selected)`)}`);
	}

	return lines;
};

const drawListState = ({ status, progress, error }, width, style) => {
	if (status === 'error')
		return error.split('\n').flatMap(line => wrap(line, width - 4)).map(line => style('red', `  ${line}`));

	return [style('dim', status === 'loading' ? `  Loading: ${truncate(progress ?? 'starting', width - 12)}` : '  Answer the earlier tabs first.')];
};

const drawText = ({ question, cursor, suggestions }, width, height, style) => {
	// Keep the text cursor visible when the text is longer than the window.
	const available = width - 7;
	const start = Math.max(0, cursor - available + 1);
	const text = question.value.slice(start, start + available);
	const at = cursor - start;
	const mark = style.hasColor ? style('inverse', text[at] ?? ' ') : `|${text[at] ?? ''}`;
	const lines = [`  ${style(['bold', 'cyan'], '>')} ${text.slice(0, at)}${mark}${text.slice(at + 1)}`];

	if (suggestions.length > 0) {
		const shown = suggestions.slice(0, Math.max(3, height - FIXED_ROWS));
		lines.push('', ...shown.map(name => style('cyan', truncate(`    ${name}`, width))));
		if (shown.length < suggestions.length)
			lines.push(style('dim', `    ... and ${suggestions.length - shown.length} more`));
	}

	return lines;
};

const drawMissing = (missing, width, style) => [
	'  Still to answer:',
	'',
	...missing.map(({ tab, label, problem }) => style('yellow', truncate(`  ${tab}: ${label} ${problem}`, width))),
	'',
	style('dim', '> Export')
];

const drawExport = (wizard, width, height, style) => {
	const missing = wizard.getMissing();
	if (missing.length > 0)
		return drawMissing(missing, width, style);

	const { answers, questions } = wizard;
	const lines = [];
	const add = (name, value, maxLines = 2) => {
		const wrapped = wrap(value, width - 13);
		if (wrapped.length > maxLines)
			wrapped[maxLines - 1] = truncate(wrapped[maxLines - 1], width - 14) + '…';

		const [first, ...rest] = wrapped.slice(0, maxLines);
		lines.push(`  ${style('dim', name.padEnd(8))}  ${first}`, ...rest.map(line => ' '.repeat(12) + line));
	};

	add('Build', wizard.getBuild().label, 1);
	if (answers.content.includes('terrain')) {
		add('Maps', describeValue(questions.maps));
		add('Tiles', pluralize(wizard.countTiles(), 'tile'), 1);
		add('Include', describeValue(questions.terrain) || 'only the ground');
	}

	if (answers.content.includes('tables')) {
		add('Tables', describeValue(questions.tables));
		add('Format', `${describeValue(questions.format)}, ${describeValue(questions.locales)}`);
	}

	add('Folder', questions.out.value);
	add('Existing', describeValue(questions.existing), 1);
	add('Clean-up', describeValue(questions.cleanup), 1);
	lines.push('', `${style('cyan', '>')} ${style(['bold', 'cyan'], 'Export')}`);

	const command = wrap(formatCommand(toArguments(wizard.getExportOptions())), width - 2);
	const room = height - lines.length - 10;
	if (room > 0) {
		lines.push('', style('dim', truncate('  The same as a command:', width)), ...command.slice(0, room).map(line => `  ${line}`));
		if (command.length > room)
			lines.push(style('dim', truncate('  ... shown in full after the export', width)));
	}

	return lines;
};

/**
 * @param {import('./wizard-state').Wizard} wizard
 * @param {{columns?: number, rows?: number, color?: boolean}} terminal
 * @returns {string[]}
 */
const draw = (wizard, { columns = 80, rows = 24, color = true }) => {
	const style = (format, text) => color && format ? styleText(format, text, { validateStream: false }) : text;
	style.hasColor = color;

	const width = columns - 1;
	const { question, message } = wizard;
	const lines = [...drawTabs(wizard, width, style), ''];

	if (!question) {
		lines.push(...drawExport(wizard, width, rows, style));
	} else {
		for (const earlier of wizard.getQuestions().slice(0, wizard.questionIndex))
			lines.push(style('dim', truncate(`  ${earlier.label} ${describeValue(earlier)}`, width)));

		lines.push(`  ${style('bold', truncate(question.label, width - 2))}`, '');
		if (question.note)
			lines.push(...wrap(question.note, width - 2).map(line => style('dim', `  ${line}`)), '');

		const list = question.list && wizard.lists[question.list];
		if (question.type === 'text')
			lines.push(...drawText(wizard, width, rows, style));
		else if (list && list.status !== 'ready')
			lines.push(...drawListState(list, width, style));
		else
			lines.push(...drawList(wizard, width, rows, style));
	}

	lines.push('');
	if (message)
		lines.push(...wrap(message, width - 2).map(line => style('yellow', `  ${line}`)), '');

	const filterHelp = question?.filterable ? ' · type to filter' : '';
	const help = HELP[question?.type ?? 'export'] + filterHelp + ' · Esc back · Ctrl+C quit';
	lines.push(style('dim', truncate(`  ${help}`, width)));
	return lines;
};

module.exports = { draw };
