/** On a machine without a screen, the owner gets in from another device without editing a URL: `arbe invite`, and the
 * server as it starts, give the owner link at the address `tailscale serve` gives the house, a Tailscale Service's before the machine's, though invites keep to the machine's, or the localhost one and the command that
 * makes one, with the step before it when Tailscale won't let this user change Serve */
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { base, check, db, done, kill, repo, server, servePort, until } from './lib.js'

// A `tailscale` that's up, with MagicDNS and HTTPS on, serves whatever serve.json beside it says, and has the
// operator prefs.json names
const bin = path.join(path.dirname(db), 'bin')
mkdirSync(bin)
writeFileSync(
	path.join(bin, 'tailscale'),
	`#!/bin/sh
case "$1 $2" in
"serve status") cat "${bin}/serve.json" 2>/dev/null || echo '{}' ;;
"debug prefs") cat "${bin}/prefs.json" ;;
"status --json") echo '{"BackendState":"Running","CurrentTailnet":{"MagicDNSEnabled":true},"CertDomains":["box.tail1.ts.net"]}' ;;
*) exit 1 ;;
esac
`,
)
chmodSync(path.join(bin, 'tailscale'), 0o755)
const operator = (user) =>
	writeFileSync(path.join(bin, 'prefs.json'), JSON.stringify({ OperatorUser: user }))
operator(os.userInfo().username)
const env = { PATH: `${bin}:${process.env.PATH}` }

const cli = async (...args) =>
	(
		await promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
			cwd: repo,
			env: { ...process.env, DB_PATH: db },
			timeout: 8000,
		})
	).stdout
/** The owner link the server printed as it started, once it has */
const said = (srv) => until(() => Promise.resolve(/^ +open +(.*)$/m.exec(srv.printed)?.[1]))

let srv = await server(env)
const ownerKey = readFileSync(path.join(path.dirname(db), 'owner.key'), 'utf8').trim()
const fix = `Run \`tailscale serve --bg ${servePort}\` here.`
{
	const printed = await cli('invite')
	check(
		printed.startsWith(`${base}/#key=${ownerKey}\n`) && printed.includes(fix),
		'unserved, `arbe invite` gives the localhost link and the command that lets other devices in',
		printed,
	)
	await until(() => Promise.resolve(/^ +reach /m.test(srv.printed)))
	check(
		srv.printed.startsWith(`arbe  ${base}/#key=${ownerKey}\n`) &&
			!/^ +open /m.test(srv.printed) &&
			/^ +reach +.*Run `tailscale serve/m.test(srv.printed),
		'so does the server as it starts, the localhost link first',
		srv.printed,
	)
}

// On Linux only root and the operator change Serve; anyone else's `tailscale serve` is refused
if (process.platform === 'linux' && process.getuid?.() !== 0) {
	operator('')
	const printed = await cli('invite')
	check(
		printed.includes(
			`Tailscale lets only root and its operator change Serve: run \`sudo tailscale set --operator=$USER\` once, then \`tailscale serve --bg ${servePort}\`.`,
		),
		'when this user isn’t Tailscale’s operator, the fix names that first',
		printed,
	)
	operator(os.userInfo().username)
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
check(
	(await cli('invite')) ===
		`https://box.tail1.ts.net/#key=${ownerKey}\nOn this machine: ${base}/#key=${ownerKey}\n`,
	'served, `arbe invite` gives the link at Serve’s address, then the localhost one',
)

// A Tailscale Service proxying to the house has a name of its own, which the owner's devices on its tailnet open, but
// a friend on another tailnet can't reach a Service, only a machine shared with them: invites keep to the machine
const web = (host) => ({
	TCP: { 443: { HTTPS: true } },
	Web: { [`${host}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${servePort}` } } } },
})
writeFileSync(
	path.join(bin, 'serve.json'),
	JSON.stringify({ Services: { 'svc:arbe': web('arbe.tail1.ts.net') } }),
)
check(
	(await cli('invite')) ===
		`https://arbe.tail1.ts.net/#key=${ownerKey}\nOn this machine: ${base}/#key=${ownerKey}\n`,
	'served through a Tailscale Service, `arbe invite` gives the link at the Service’s address',
)
{
	const printed = await cli('invite', 'sam')
	check(
		printed.includes(
			`friends on other tailnets can’t reach a Service. Run \`tailscale serve --bg ${servePort}\` here`,
		) && !printed.includes('#key='),
		'with only a Service, `arbe invite NAME` says friends on other tailnets can’t reach it, and how to serve the machine',
		printed,
	)
}

writeFileSync(
	path.join(bin, 'serve.json'),
	JSON.stringify({
		...web('box.tail1.ts.net'),
		Services: { 'svc:arbe': web('arbe.tail1.ts.net') },
	}),
)
check(
	(await cli('invite')).startsWith(`https://arbe.tail1.ts.net/#key=${ownerKey}\n`),
	'served both ways, `arbe invite` still opens the Service',
)
{
	const printed = await cli('invite', 'sam')
	check(
		printed.includes(' on arbe: https://box.tail1.ts.net/#key=') && !printed.includes('arbe.tail1'),
		'but an invite brings its friend in at the machine’s own address',
		printed,
	)
}

await kill(srv)
srv = await server(env)
const line = await said(srv)
check(
	line === `https://arbe.tail1.ts.net/#key=${ownerKey}`,
	'and the server prints it as it starts',
	line,
)

done()
