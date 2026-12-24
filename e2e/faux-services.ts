/**
 * Faux Clerk et faux Resend pour les tests de l'appli construite : rien ne sort de la machine.
 *
 * L'appli tourne avec CLERK_API_URL et RESEND_BASE_URL pointés ici. Les vrais SDK restent en jeu :
 * Clerk vérifie de vrais jetons RS256 avec les clés publiques servies par /v1/jwks, Resend envoie
 * de vrais emails rendus, et les tests les relisent ensuite.
 *
 * La paire de clés est créée à chaque démarrage : aucun secret dans le dépôt.
 *
 * Usage : bun e2e/faux-services.ts (port FAUX_SERVICES_PORT, 4010 par défaut)
 */
import { createSign, generateKeyPairSync } from 'node:crypto'

const PORT = Number(process.env.FAUX_SERVICES_PORT ?? 4010)
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3000'
const KID = `cle-${crypto.randomUUID()}`

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }

type ClerkUser = {
	id: string
	email: string
	firstName: string
	lastName: string
	publicMetadata: Record<string, unknown>
}

const users = new Map<string, ClerkUser>()
const emails: Record<string, unknown>[] = []

/** En-tête exact « application/json » : avec un charset, le SDK Clerk renvoie le texte sans le convertir. */
const json = (value: unknown, status = 200) =>
	new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/**
 * Jeton de session au format de Clerk, valable une heure. « cat » est la catégorie des jetons de
 * session : depuis @clerk/backend 3.28, le SDK traite un jeton qui ne la porte pas comme une déconnexion.
 */
function sessionToken(userId: string): string {
	const now = Math.floor(Date.now() / 1000)
	const body = `${base64url({ alg: 'RS256', cat: 'cl_B7d4PD111AAA', kid: KID, typ: 'JWT' })}.${base64url({
		iss: 'https://clerk.example.invalid',
		azp: APP_URL,
		sub: userId,
		sid: `sess_${userId}`,
		iat: now - 5,
		nbf: now - 10,
		exp: now + 3600,
	})}`
	return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey).toString('base64url')}`
}

/** Même forme que l'API Clerk (snake_case) : le SDK la convertit lui-même. */
function clerkUserJson(user: ClerkUser) {
	const emailId = `idn_${user.id}`
	return {
		object: 'user',
		id: user.id,
		first_name: user.firstName,
		last_name: user.lastName,
		primary_email_address_id: emailId,
		email_addresses: [
			{ object: 'email_address', id: emailId, email_address: user.email, verification: null, linked_to: [] },
		],
		phone_numbers: [],
		web3_wallets: [],
		external_accounts: [],
		public_metadata: user.publicMetadata,
		private_metadata: {},
		unsafe_metadata: {},
		created_at: Date.now(),
		updated_at: Date.now(),
	}
}

const server = Bun.serve({
	port: PORT,
	hostname: '127.0.0.1',
	routes: {
		'/sante': () => json({ status: 'ok' }),

		// --- Clerk (API serveur) ---
		'/v1/jwks': () => json({ keys: [jwk] }),
		'/v1/users/:id': req => {
			const user = users.get(req.params.id)
			return user ? json(clerkUserJson(user)) : json({ errors: [] }, 404)
		},
		'/v1/users/:id/metadata': {
			PATCH: async req => {
				const user = users.get(req.params.id)
				if (!user) return json({ errors: [] }, 404)
				const body = (await req.json()) as { public_metadata?: Record<string, unknown> }
				Object.assign(user.publicMetadata, body.public_metadata)
				return json(clerkUserJson(user))
			},
		},

		// --- Resend ---
		'/emails': {
			POST: async req => {
				emails.push((await req.json()) as Record<string, unknown>)
				return json({ id: crypto.randomUUID() })
			},
		},

		// --- Réservé aux tests ---
		'/test/comptes': {
			POST: async req => {
				const user = { publicMetadata: {}, ...((await req.json()) as Omit<ClerkUser, 'publicMetadata'>) }
				users.set(user.id, user)
				return json({ token: sessionToken(user.id) })
			},
		},
		'/test/comptes/:id': req => json(users.get(req.params.id) ?? null),
		'/test/emails': () => json(emails),
	},
	fetch(req) {
		console.error(`appel inattendu : ${req.method} ${new URL(req.url).pathname}`)
		return json({ errors: [] }, 404)
	},
})

console.log(`Faux Clerk et faux Resend sur ${server.url}`)
