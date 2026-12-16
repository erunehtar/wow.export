const { createFolder } = require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const host = require('../src/host');
const output = require('../src/output');

host.start();
const FileWriter = host.requireApp('file-writer');
const dir = createFolder('output');
output.useExportDirectory(dir);

test('a file appears only once it is complete', async () => {
	const file = path.join(dir, 'a.txt');
	const writer = new FileWriter(file);
	await writer.writeLine('x'.repeat(200000));
	await writer.writeLine('end');
	assert.equal(fs.existsSync(file), false);

	writer.close();
	await output.flush();
	assert.equal(fs.readFileSync(file, 'utf8'), 'x'.repeat(200000) + '\nend\n');
});

test('a failed write is reported once and does not hang', async () => {
	const writer = new FileWriter(path.join(dir, 'missing folder', 'b.txt'));
	await writer.writeLine('data');
	writer.close();
	await assert.rejects(output.flush(), /Could not write .*b\.txt/);
	await output.flush();
});

test('writing continues without waiting after the disk fails', async () => {
	const writer = new FileWriter(path.join(dir, 'c.txt'));
	await writer.writeLine('x'.repeat(200000)); // Now waiting to drain.
	writer.stream.destroy(new Error('disk full'));
	await writer.writeLine('more');
	await writer.writeLine('more');
	writer.close();
	await assert.rejects(output.flush(), /disk full/);
	assert.equal(fs.existsSync(path.join(dir, 'c.txt')), false);
});

test('leftovers of dead processes are removed, those of running ones are not', () => {
	const root = path.join(dir, output.TEMP_FOLDER);
	fs.mkdirSync(path.join(root, '999999999'), { recursive: true });
	fs.mkdirSync(path.join(root, String(process.ppid)), { recursive: true });
	output.useExportDirectory(dir);
	assert.deepEqual(fs.readdirSync(root).sort(), [String(process.pid), String(process.ppid)].sort());

	output.removeTempFiles(dir, process.ppid);
	output.removeTempFiles(dir);
	assert.equal(fs.existsSync(root), false);
});
