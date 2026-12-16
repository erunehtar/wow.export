/**
 * The user asked for something that does not exist or makes no sense (exit code 2),
 * as opposed to an export that went wrong (exit code 1).
 */
class UsageError extends Error {}

const EXIT = {
	SUCCESS: 0,
	FAILURE: 1,
	USAGE: 2,
	CANCELLED: 130
};

module.exports = { UsageError, EXIT };
