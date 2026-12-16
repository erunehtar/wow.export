#!/usr/bin/env node
// Console exporter built on the wow.export app's code. See README.md.
const path = require('path');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
	console.error(`wow.export-cli needs Node.js 22.13 or newer; this is ${process.versions.node}.`);
	process.exit(1);
}

const log = require('./src/log');
const { LOG_DIR } = require('./src/paths');
const { UsageError, EXIT } = require('./src/errors');
const { ConsoleUI } = require('./src/ui');

const createLogFile = () => {
	const time = new Date().toISOString().replace(/\..*/, '').replace(/[-:]/g, '').replace('T', '-');
	log.open(path.join(LOG_DIR, `${time}-${process.pid}.log`));
};

const main = async () => {
	const args = process.argv.slice(2);
	const { COMMANDS, INTERNAL_COMMANDS, parse } = require('./src/options');
	const commands = require('./src/commands');

	// Reports problems that occur before the flags are known.
	let ui = new ConsoleUI();

	try {
		if (args.length === 0) {
			if (!process.stdin.isTTY || !process.stderr.isTTY)
				throw new UsageError('Interactive mode needs a terminal. Run "wow.export-cli --help" to see the commands.');

			createLogFile();
			return await commands.interactive(ui);
		}

		if (['--help', '-h', 'help'].includes(args[0])) {
			console.log(commands.HELP);
			return EXIT.SUCCESS;
		}

		const [name, ...rest] = args;
		if (!Object.hasOwn(COMMANDS, name))
			throw new UsageError(`Unknown command: ${name}. Available: ${Object.keys(COMMANDS).filter(e => !INTERNAL_COMMANDS.includes(e)).join(', ')}`);

		const { values, positionals } = parse(rest, COMMANDS[name]);
		if (values.help) {
			console.log(commands.HELP);
			return EXIT.SUCCESS;
		}

		if (values.verbose && values.quiet)
			throw new UsageError('--verbose and --quiet cannot be combined');

		ui.close();
		ui = new ConsoleUI(values);

		const expected = name === 'cache' ? 1 : 0;
		if (positionals.length > expected)
			throw new UsageError(`Unexpected argument: ${positionals[expected]}`);

		if (name !== 'cache')
			createLogFile();

		return await commands[name](values, ui, positionals);
	} catch (e) {
		ui.setPhase(null);
		if (e instanceof UsageError) {
			ui.error(e.message);
			return EXIT.USAGE;
		}

		log.write('%s', e.stack);
		ui.error(e.message);
		if (log.file)
			ui.info(`Log: ${log.file}`);

		return EXIT.FAILURE;
	} finally {
		ui.close();
	}
};

const exit = code => {
	log.close();

	// Let Node finish by itself: calling process.exit() while connections are open can crash it on
	// Windows, and cuts off piped output. The timer is for anything that would keep it running.
	process.exitCode = code;
	globalThis[Symbol.for('undici.globalDispatcher.1')]?.destroy().catch(() => {});
	setTimeout(() => process.exit(), 3000).unref();
};

const crash = e => {
	log.append('error', e?.stack ?? String(e));
	console.error(`\nUnexpected error: ${e?.stack ?? e}`);
	log.close();
	process.exit(EXIT.FAILURE);
};

process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

main().then(exit, crash);
