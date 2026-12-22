/**
 * Chargé avant les tests d'intégration (bun test --preload).
 *
 * Restent réels : PocketBase (jetable), les SDK pocketbase et resend, react-email, zod, ics et la
 * vérification de signature des webhooks Clerk. Ne sont remplacés que les bords qui n'existent
 * qu'à l'intérieur d'une requête Next : session Clerk, cache de Next, garde « server-only ».
 */
import { mock } from 'bun:test'
import { session } from './session'

for (const name of ['POCKETBASE_URL', 'POCKETBASE_SUPERUSER_TOKEN', 'RESEND_BASE_URL']) {
	const value = process.env[name]
	if (!value) throw new Error(`${name} est requis (voir le job « fumee » de .github/workflows/ci.yml)`)
	// Ces tests écrivent dans la base et envoient des emails : jamais ailleurs que sur cette machine
	if (name.endsWith('_URL') && !['127.0.0.1', 'localhost'].includes(new URL(value).hostname)) {
		throw new Error(`${name} doit désigner cette machine, pas un service réel`)
	}
}

process.env.RESEND_API_KEY = 'factice'
process.env.EMAIL_FROM = 'factice@example.invalid'
process.env.NEXT_PUBLIC_APP_URL ??= 'http://127.0.0.1:3000'
process.env.CLERK_WEBHOOK_SIGNING_SECRET = `whsec_${Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64')}`

mock.module('server-only', () => ({}))
mock.module('next/cache', () => ({ revalidatePath: () => {} }))
mock.module('@clerk/nextjs/server', () => ({
	auth: async () => ({ userId: session.clerkId }),
	currentUser: async () => null,
	clerkClient: async () => {
		throw new Error('appel à Clerk inattendu dans ces tests')
	},
}))
