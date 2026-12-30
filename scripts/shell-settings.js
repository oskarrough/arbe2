/** Strip the caller’s house settings before starting a scratch server or runner.
 * Return them so try.js can opt back into the caller’s MODULES. */
export function takeShellSettings(env) {
	const shellEnv = {}
	for (const name of [
		'MODULES',
		'MEMORY_MODEL',
		'SEARCH_URL',
		'STATUS',
		'ARBE_HOUSE',
		'ARBE_DESKTOP_HOUSE',
		'ARBE_OWNER_KEY',
		'ARBE_KEY',
		'ARBE_LENT',
		'ARBE_LAUNCHER',
		'ARBE_AGENT_OF',
		'ARBE_SERVER',
		'SERVE_PORT',
		'TYPESAFE_API_KEY',
		'DIRECTOR_MODEL',
	]) {
		shellEnv[name] = env[name]
		delete env[name]
	}

	return shellEnv
}
