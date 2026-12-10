const printableName = (name) =>
	String(name ?? '')
		.normalize('NFKC')
		.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim()

/** A person's name as one line of printable text, so no name runs on into a line that reads as another author's */
export const authorLine = (name) => [...printableName(name)].slice(0, 40).join('').trim() || 'anon'

/** A person as the server names them: `~`, then their login with `@` written `+`, so no person reads as a bot (letters,
 * digits, dot, dash) or an agent (anything with `@`). Never shortened, so two logins never become one name. */
export const personName = (login) =>
	`~${String(login)
		.normalize('NFKC')
		.replace(/^~/, '')
		.replace(/[\p{Cc}\p{Cf}\s]/gu, '')
		.replaceAll('@', '+')}`

/** The owner's name as written in arbe.json: one line, no `@`, which would make it an agent, and no leading `~`, which
 * marks a tailnet login; else it throws */
export function ownerName(name) {
	const clean = printableName(name)
	if (!clean || clean.length > 40 || clean.includes('@') || clean.startsWith('~'))
		throw new Error("owner is the owner's name: 1 to 40 characters, no @, not starting with ~")
	return clean
}
