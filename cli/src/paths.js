// Locations used by the CLI. Kept free of other imports so anything can load it.
const os = require('os');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const getDefaultDataDir = () => {
	if (process.platform === 'win32')
		return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'wow.export-cli');

	if (process.platform === 'darwin')
		return path.join(os.homedir(), 'Library', 'Application Support', 'wow.export-cli');

	return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'wow.export-cli');
};

// WOW_EXPORT_CLI_DATA exists so tests can run against a throwaway folder.
const DATA_DIR = process.env.WOW_EXPORT_CLI_DATA || getDefaultDataDir();

module.exports = {
	REPO_ROOT,
	DATA_DIR,
	SOURCE_DIR: path.join(REPO_ROOT, 'src', 'js'),
	CACHE_DIR: path.join(DATA_DIR, 'casc'),
	RESOURCE_DIR: path.join(DATA_DIR, 'resources'),
	LOG_DIR: path.join(DATA_DIR, 'logs'),
	ANSWERS_FILE: path.join(DATA_DIR, 'interactive.json'),
	INCOMPLETE_FILE: path.join(DATA_DIR, 'incomplete.json')
};
