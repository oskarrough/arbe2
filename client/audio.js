/** A recording's only address, in Markdown and on a saved HTML page. */
const path = String.raw`/api/audio/[a-f0-9]{64}\.(?:wav|mp3)`
export const audioUrl = new RegExp(`^${path}$`)
export const audioInText = new RegExp(String.raw`!\[\]\(${path}\)`, 'g')
