import { defineConfig, devices } from '@playwright/test'

/**
 * Parcours dans un vrai navigateur, sur l'appli construite (next build puis next start).
 * PocketBase jetable, faux services (e2e/faux-services.ts) et appli sont démarrés avant :
 * voir le job « fumee » de .github/workflows/ci.yml.
 */
export default defineConfig({
	testDir: './e2e',
	// Pas .spec ni .test : « bun test » ramasserait ces fichiers
	testMatch: '**/*.e2e.ts',
	forbidOnly: !!process.env.CI,
	workers: 1,
	retries: 0,
	timeout: 45_000,
	expect: { timeout: 10_000 },
	reporter: 'list',
	use: {
		...devices['Desktop Chrome'],
		baseURL: process.env.APP_URL ?? 'http://127.0.0.1:3000',
		locale: 'fr-FR',
		timezoneId: 'Europe/Paris',
		trace: 'retain-on-failure',
	},
})
