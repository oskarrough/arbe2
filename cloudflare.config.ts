/** The welcome page as a public site: `npx cf deploy client` publishes client/ as this Worker, less what client/.assetsignore leaves out. */
export default {
	accountId: 'b29de5cf62555d67d57242aeddc91344',
	worker: {
		name: 'arbe-welcome',
		domains: ['arbe.house'],
		compatibilityDate: '2026-12-01',
	},
}
