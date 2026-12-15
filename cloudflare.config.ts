export default {
	accountId: 'b29de5cf62555d67d57242aeddc91344',
	worker: {
		name: 'arbe-welcome',
		entrypoint: './worker.js',
		domains: ['arbe.house'],
		compatibilityDate: '2026-12-01',
		assets: {
			runWorkerFirst: ['/docs', '/docs/*'],
		},
		env: {
			ASSETS: { type: 'assets' },
		},
	},
}
