/** Inviting someone gives the owner one message to send: join this machine on Tailscale, with the share link the house
 * keeps, then open the invite link. Without a share link it's the invite alone; when nobody else can reach the house,
 * it's the step that fixes that instead. */
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { api, base, check, configDir, db, done, repo, server, servePort } from './lib.js'

// A `tailscale` that's up as 100.64.0.7 and serves whatever serve.json beside it says
const bin = path.join(path.dirname(db), 'bin')
mkdirSync(bin)
writeFileSync(
	path.join(bin, 'tailscale'),
	`#!/bin/sh
case "$1 $2" in
"serve status") cat "${bin}/serve.json" 2>/dev/null || echo '{}' ;;
"debug prefs") echo '{"OperatorUser":"'"$(id -un)"'"}' ;;
"status --json") echo '{"BackendState":"Running","CurrentTailnet":{"MagicDNSEnabled":true},"CertDomains":["box.tail1.ts.net"],"Self":{"TailscaleIPs":["100.64.0.7","fd7a::7"]}}' ;;
*) exit 1 ;;
esac
`,
)
chmodSync(path.join(bin, 'tailscale'), 0o755)
await server({ PATH: `${bin}:${process.env.PATH}` })
/** The house's name, the machine's, which the message opens with */
const house = os.hostname()
const houseRe = house.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

const arbe = async (...args) =>
	(
		await promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
			cwd: repo,
			timeout: 8000,
		})
	).stdout

{
	const printed = await arbe('invite', 'sam')
	check(
		printed.includes(`Run \`tailscale serve --bg ${servePort}\` here.`) &&
			printed.includes('arbe invite sam` again') &&
			!printed.includes('#key='),
		'when nobody else can reach the house, `arbe invite NAME` gives the step that fixes it, not a link that only works here',
		printed,
	)
}

writeFileSync(
	path.join(bin, 'serve.json'),
	JSON.stringify({
		TCP: { 443: { HTTPS: true } },
		Web: {
			'box.tail1.ts.net:443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${servePort}` } } },
		},
	}),
)
{
	const printed = await arbe('invite', 'sam')
	const { key } = (await api('POST', '/api/invites', { name: 'sam' })).json
	const again = (await api('GET', '/api/invites')).json
	const link = again.invites.find((one) => one.name === 'sam').link
	check(
		new RegExp(
			String.raw`\n\nOpen ${houseRe} on arbe: https://box\.tail1\.ts\.net/#key=\S+\n`,
		).test(printed) && !printed.includes('Join my machine'),
		'without a share link, the message is the invite alone',
		printed,
	)
	check(
		printed.includes('https://login.tailscale.com/admin/machines/100.64.0.7') &&
			printed.includes('--share'),
		'and says where to share this machine in Tailscale',
		printed,
	)
	check(
		Boolean(key) && again.machine === 'https://login.tailscale.com/admin/machines/100.64.0.7',
		'the page gets the same machine page',
		again.machine,
	)
	check(
		again.invites.find((one) => one.name === 'sam').message === `Open ${house} on arbe: ${link}`,
		'and each invite’s message',
	)
}

const share = 'https://login.tailscale.com/admin/invite/abc123'
{
	const printed = await arbe('invite', 'ana', '--share', share)
	check(
		new RegExp(
			String.raw`\n\n1\. Join my machine on Tailscale: ${share.replaceAll('.', String.raw`\.`)}\n2\. Then open ${houseRe} on arbe: https://box\.tail1\.ts\.net/#key=\S+\n$`,
		).test(printed),
		'with --share, the message joins the machine first, then opens arbe',
		printed,
	)
}
{
	const printed = await arbe('invite', 'kim')
	check(
		printed.includes(
			`1. Join my machine on Tailscale: ${share}\n2. Then open ${house} on arbe: https://`,
		),
		'and the house remembers the share link for the next invite',
		printed,
	)
	check(
		JSON.parse(readFileSync(path.join(configDir, 'arbe.json'), 'utf8')).share === share,
		'in its settings',
	)
}

check(
	(await api('POST', '/api/share', { share: '' })).json.share === '' &&
		(await arbe('invite', 'kim')).includes(`\n\nOpen ${house} on arbe: `),
	'forgetting the share link brings back the invite alone',
)
check(
	(await api('POST', '/api/share', { share: 'not a link' })).status >= 400,
	'and a share link has to be one',
)

done()
