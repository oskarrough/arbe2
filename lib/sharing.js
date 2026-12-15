/** The line that serves a house on the tailnet: the machine's first at its plain https address, a named one (`arbe
 * house`) at its Serve port's number, so it never takes the first one's place */
export const serveLine = (servePort, house) =>
	house && house !== 'default'
		? `tailscale serve --bg --https=${servePort} ${servePort}`
		: `tailscale serve --bg ${servePort}`
/** Why nobody on another machine can reach the house, or only the owner's tailnet can, and the one step that fixes it, as Settings → House → People says it;
 * `fix` as the server's serveFix names it */
export const unreachable = (fix, line) => {
	const serve = `\`${line}\``
	const admin = 'Tailscale’s DNS settings, https://login.tailscale.com/admin/dns'
	if (fix === 'address')
		return `Nothing answers at the house's address yet: point Tailscale Serve there at this house's Serve port, as ${serve} does here.`
	if (fix === 'service')
		return `Only a Tailscale Service serves this house, and friends on other tailnets can’t reach a Service. Run ${serve} here so they reach it through this machine.`
	return `Nobody else can reach this house yet. ${
		{
			tailscale: `Tailscale isn’t running here: run \`tailscale up\`, then ${serve}.`,
			magicdns: `MagicDNS is off for your tailnet: turn it on, with HTTPS, in ${admin}, then run ${serve}.`,
			https: `HTTPS is off for your tailnet: turn it on in ${admin}, then run ${serve}.`,
			operator: `Tailscale lets only root and its operator change Serve: run \`sudo tailscale set --operator=$USER\` once, then ${serve}.`,
		}[fix] ?? `Run ${serve} here.`
	}`
}
