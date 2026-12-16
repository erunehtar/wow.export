require('./helper');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SOURCE_DIR } = require('../src/paths');
const { createConfig } = require('../src/config');

// The parts of the app the CLI runs. If upstream makes them read a new setting, decide on a value
// for it in src/config.js.
const ENGINE = ['casc', 'db', '3D/exporters', '3D/loaders', '3D/writers', 'core.js', 'generics.js', 'buffer.js'];

const listSources = location => fs.statSync(location).isDirectory()
	? fs.readdirSync(location, { recursive: true }).filter(e => e.endsWith('.js')).map(e => path.join(location, e))
	: [location];

// Read only by app features the CLI does not use.
const UNUSED = new Set(['realmListURL']);

test('every setting the engine reads has a fixed value', () => {
	const config = createConfig();
	const missing = new Set();

	for (const file of ENGINE.flatMap(e => listSources(path.join(SOURCE_DIR, e)))) {
		for (const [, key] of fs.readFileSync(file, 'utf8').matchAll(/(?:\bview\??|(?<![\w.]))\.?config\??\.([a-z]\w+)\b(?!\s*\()/g)) {
			if (!(key in config) && !UNUSED.has(key))
				missing.add(`${key} (${path.relative(SOURCE_DIR, file)})`);
		}
	}

	assert.deepEqual([...missing], []);
});
