// Load this first: it keeps tests away from the CLI's real data folder.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wow.export-cli-test-'));
process.env.WOW_EXPORT_CLI_DATA = path.join(root, 'data');
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

const createFolder = name => {
	const dir = path.join(root, name);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
};

module.exports = { root, createFolder };
