// Remembers which models were exported in this run, so a model placed on many tiles is written
// once, by one process. Everyone else gets the result of whoever exported it.
class ModelRegistry {
	#models = new Map();

	/**
	 * @param {string} key
	 * @param {*} [owner] Who is asking; see abandon().
	 * @param {{fileDataID: number, fileName: string}} [model] What the key stands for.
	 * @returns {Promise<null|{error: string|null}>} null if the caller must export the model and
	 * then call settle(); otherwise the result, once there is one.
	 */
	claim(key, owner = null, model = null) {
		const existing = this.#models.get(key);
		if (existing)
			return existing.result;

		const { promise, resolve } = Promise.withResolvers();
		this.#models.set(key, { owner, model, settled: false, result: promise, resolve });
		return Promise.resolve(null);
	}

	/**
	 * @param {string} key
	 * @param {string|null} error null if the model was exported.
	 */
	settle(key, error) {
		const entry = this.#models.get(key);
		if (entry && !entry.settled) {
			entry.settled = true;
			entry.resolve({ error });
		}
	}

	/**
	 * Fail every model an owner was still working on.
	 * @returns {object[]} Those models.
	 */
	abandon(owner, error) {
		const abandoned = [];
		for (const [key, entry] of this.#models) {
			if (entry.owner === owner && !entry.settled) {
				this.settle(key, error);
				abandoned.push(entry.model);
			}
		}

		return abandoned;
	}
}

module.exports = { ModelRegistry };
