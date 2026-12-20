/**
 * Test de fumée de l'appli construite, lancé par la CI (job « Test de fumée ») sur chaque PR.
 *
 * Prérequis : l'appli tourne (`bun run build` puis `bun run start`) et parle à un PocketBase
 * jetable déjà préparé par `bun run setup:pocketbase`. Le script y crée une prof, une réunion
 * et un créneau, puis vérifie que les pages principales répondent comme attendu.
 *
 * Usage : APP_URL=http://127.0.0.1:3000 POCKETBASE_URL=… POCKETBASE_SUPERUSER_TOKEN=… bun scripts/fumee.ts
 *
 * Ne jamais le lancer contre la production : il écrit dans la base.
 */

const APP_URL = (process.env.APP_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '')
const PB_URL = process.env.POCKETBASE_URL
const PB_TOKEN = process.env.POCKETBASE_SUPERUSER_TOKEN

if (!PB_URL || !PB_TOKEN) {
	console.error('POCKETBASE_URL et POCKETBASE_SUPERUSER_TOKEN sont requis')
	process.exit(1)
}

async function pbCreate<T extends { id: string }>(collection: string, body: Record<string, unknown>): Promise<T> {
	const res = await fetch(`${PB_URL}/api/collections/${collection}/records`, {
		method: 'POST',
		headers: { Authorization: PB_TOKEN as string, 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	})
	if (!res.ok) throw new Error(`création dans ${collection} → ${res.status}: ${await res.text()}`)
	return (await res.json()) as T
}

/** Format de date attendu par PocketBase : « 2026-01-02 08:30:00.000Z » */
function pbDate(d: Date): string {
	return d.toISOString().replace('T', ' ')
}

type Check = {
	path: string
	status: number
	/** Textes qui doivent tous figurer dans la réponse */
	contains?: string[]
	/** Pour une redirection : début attendu de l'en-tête Location (chemin) */
	location?: string
}

async function run(check: Check): Promise<string | null> {
	let res: Response
	try {
		res = await fetch(`${APP_URL}${check.path}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
	} catch (err) {
		return `${check.path} : pas de réponse (${String(err)})`
	}
	const body = await res.text()
	if (res.status !== check.status) return `${check.path} : statut ${res.status}, attendu ${check.status}`
	if (check.location) {
		const location = new URL(res.headers.get('location') ?? '', APP_URL)
		if (!location.pathname.startsWith(check.location)) {
			return `${check.path} : redirige vers ${location.pathname}, attendu ${check.location}`
		}
	}
	for (const text of check.contains ?? []) {
		if (!body.includes(text)) return `${check.path} : « ${text} » absent de la réponse`
	}
	return null
}

// Nom distinct du main() de setup-pocketbase.ts : le typage de next build voit ces scripts dans une même portée
async function fumee() {
	// Données de test : une prof, une réunion ouverte, un créneau dans deux jours
	const id = crypto.randomUUID().slice(0, 8)
	const teacher = await pbCreate<{ id: string }>('users', {
		clerk_id: `user_fumee_${id}`,
		email: `prof-${id}@example.invalid`,
		first_name: 'Camille',
		last_name: 'Fumée',
		role: 'teacher',
	})
	const title = `Réunion de fumée ${id}`
	const slug = `fumee-${id}`
	const event = await pbCreate<{ id: string }>('events', {
		teacher: teacher.id,
		title,
		school: 'École du test',
		slug,
		status: 'open',
	})
	const start = new Date(Date.now() + 2 * 24 * 3600 * 1000)
	start.setUTCHours(15, 0, 0, 0)
	await pbCreate('slots', {
		event: event.id,
		starts_at: pbDate(start),
		ends_at: pbDate(new Date(start.getTime() + 15 * 60 * 1000)),
		capacity: 1,
	})

	const checks: Check[] = [
		{ path: '/api/health', status: 200, contains: ['"status":"ok"'] },
		{ path: '/', status: 200, contains: ['Comment ça marche', '/sign-up'] },
		{ path: '/sign-in', status: 200, contains: ['<title>Se connecter'] },
		{ path: '/sign-up', status: 200, contains: ['<title>Créer un compte gratuit'] },
		{ path: '/mentions-legales', status: 200, contains: ['Mentions légales'] },
		{ path: '/plan-du-site', status: 200, contains: ['Plan du site'] },
		{ path: '/robots.txt', status: 200, contains: ['User-Agent'] },
		{ path: '/sitemap.xml', status: 200, contains: ['<urlset'] },
		// La page que reçoivent les familles, lue dans PocketBase
		// (le titre est cherché dans le <h1> : generateMetadata le met aussi dans <title>, même quand la page échoue)
		{ path: `/r/${slug}`, status: 200, contains: [`>${title}</h1>`, 'École du test', 'Camille'] },
		// Espace connecté : un visiteur anonyme est renvoyé vers la connexion
		{ path: '/dashboard', status: 307, location: '/sign-in' },
		{ path: '/mes-reservations', status: 307, location: '/sign-in' },
	]

	const failures: string[] = []
	for (const check of checks) {
		const failure = await run(check)
		console.log(`${failure ? '✗' : '✓'} ${check.path}${failure ? ` — ${failure}` : ''}`)
		if (failure) failures.push(failure)
	}

	if (failures.length > 0) {
		console.error(`\n${failures.length} vérification(s) en échec`)
		process.exit(1)
	}
	console.log(`\n${checks.length} vérifications réussies`)
}

fumee().catch(err => {
	console.error(err)
	process.exit(1)
})
