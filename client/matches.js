/** Every word of the search is somewhere in the text, also with dashes, dots and spaces left out: sonnet55 finds sonnet-5-5. */
export const matches = (search, text) => {
	const flat = (words) => words.toLowerCase().replace(/[^a-z0-9]/g, '')
	return search
		.toLowerCase()
		.split(/\s+/)
		.every((word) => text.toLowerCase().includes(word) || flat(text).includes(flat(word)))
}
