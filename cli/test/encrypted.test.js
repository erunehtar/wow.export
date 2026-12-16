require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('util');
const { getEncryptedRows } = require('../src/export-tables');
const { explainError } = require('../src/export-terrain');
const { getExitCode, printSummary } = require('../src/job');
const { ConsoleUI } = require('../src/ui');

const createSection = (isEncrypted, recordCount, tactKeyHash, copyTableCount = 0) => ({ isEncrypted, header: { recordCount, tactKeyHash, copyTableCount } });

test('counts the rows of encrypted sections only, with their keys', () => {
	const sections = [createSection(false, 100, 0n), createSection(false, 7, 0xAAn), createSection(true, 3, 0xBBn, 2), createSection(true, 1, 0xBBn)];
	assert.deepEqual(getEncryptedRows({ sections }), { rows: 6, keys: ['00000000000000BB'] });
	assert.deepEqual(getEncryptedRows({ sections: sections.slice(0, 2) }), { rows: 0, keys: [] });
	assert.throws(() => getEncryptedRows({ sections: [{ header: {} }] }), /needs updating/);
});

test('encrypted rows are a warning in the summary, not a failure', () => {
	let text = '';
	const ui = new ConsoleUI({ stream: { write: data => text += data } });
	const summary = {
		cancelled: false, outDir: 'out', logFile: 'log', durationMs: 1000, failedModels: [],
		tiles: { total: 0, exported: 0, failed: [] },
		tables: { total: 1, exported: 1, skipped: 0, missing: [], failed: [], encrypted: [{ table: 'QuestV2', locale: 'enUS', rows: 6, keys: ['00000000000000BB'] }] }
	};

	printSummary(summary, ui);
	ui.close();
	assert.equal(getExitCode(summary), 0);
	assert.match(stripVTControlCharacters(text), /WARN .*not public yet[^]*QuestV2 \(enUS\): 6 rows, key 00000000000000BB[^]*Done/);
});

test('a missing key is explained, other errors are kept', () => {
	assert.equal(explainError('[BLTE] Missing decryption key fa505078126acb3e'), 'encrypted, and its key is not public yet (FA505078126ACB3E)');
	assert.equal(explainError('Disk full'), 'Disk full');
});
