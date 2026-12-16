// Speaks the protocol of src/worker.js without opening a build. Each map stands for a behaviour.
const send = message => process.send(message);

let pid = 0;
const finish = error => send({ type: 'result', result: { error, failedObjects: [], failedDoodads: [] } });

process.on('message', message => {
	switch (message.type) {
		case 'setup':
			pid = message.id;
			if (message.behaviour === 'cannot-start')
				return process.send({ type: 'fatal', error: 'no such build' }, () => process.exit(1));

			return send({ type: 'ready' });

		case 'tile':
			if (message.map === 'crash')
				return process.exit(9);

			// Every other tile needs the same model.
			return send({ type: 'claim', request: message.index, key: 'tree', model: { fileDataID: 7, fileName: 'tree.m2' } });

		case 'claimed':
			if (message.result !== null)
				return finish(message.result.error);

			if (process.env.FAKE_WORKER_DIES_EXPORTING)
				return setTimeout(() => process.exit(9), 100);

			return setTimeout(() => {
				send({ type: 'status', text: `exported by ${pid}` });
				send({ type: 'settle', key: 'tree', error: null });
				finish(null);
			}, 50);

		case 'finish':
			process.exit();
	}
});
