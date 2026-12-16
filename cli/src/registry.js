// Remembers which models were exported in this run, so a model placed on many tiles is written
// once, by one process. Everyone else gets the result of whoever exported it.
class ModelRegistry {
	#models = new Map();

	/**
	 * @param {string} key
	 * @param {*} [owner] Who is asking; see abandon().
	 * @returns {Promise<null|{error: string|null}>} null if the caller must export the model and
	 * then call settle(); otherwise the result, once there is one.
	 */
	claim(key, owner = null) {
		const existing = this.#models.get(key);
		if (existing)
			return existing.result;

		const { promise, resolve } = Promise.withResolvers();
		const model = { owner, settled: false, result: promise, resolve };
		this.#models.set(key, model);
		return Promise.resolve(null);
	}

	/**
	 * @param {string} key
	 * @param {string|null} error null if the model was exported.
	 */
	settle(key, error) {
		const model = this.#models.get(key);
		if (model && !model.settled) {
			model.settled = true;
			model.resolve({ error });
		}
	}

	/**
	 * Fail every model an owner was still working on.
	 * @returns {string[]} Keys of those models.
	 */
	abandon(owner, error) {
		const keys = [];
		for (const [key, model] of this.#models) {
			if (model.owner === owner && !model.settled) {
				this.settle(key, error);
				keys.push(key);
			}
		}

		return keys;
	}
}

module.exports = { ModelRegistry };
