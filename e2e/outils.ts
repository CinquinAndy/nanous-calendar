import { test as base, type Page } from '@playwright/test'
import PocketBase from 'pocketbase'

const FAUX_SERVICES = process.env.FAUX_SERVICES_URL ?? 'http://127.0.0.1:4010'
const PB_URL = process.env.POCKETBASE_URL
const PB_TOKEN = process.env.POCKETBASE_SUPERUSER_TOKEN
if (!PB_URL || !PB_TOKEN) throw new Error('POCKETBASE_URL et POCKETBASE_SUPERUSER_TOKEN sont requis')
// Ces tests écrivent dans la base : jamais ailleurs que sur cette machine
if (!['127.0.0.1', 'localhost'].includes(new URL(PB_URL).hostname)) {
	throw new Error('POCKETBASE_URL doit désigner cette machine')
}

export const pb = new PocketBase(PB_URL)
pb.autoCancellation(false)
pb.authStore.save(PB_TOKEN, null)

export const uid = () => crypto.randomUUID().slice(0, 8)

/**
 * Page qui échoue sur toute erreur JavaScript non rattrapée. Le script navigateur de Clerk vient
 * d'un domaine inexistant : sa requête est coupée et seule cette erreur de chargement est admise.
 */
export const test = base.extend({
	page: async ({ page }, use) => {
		const errors: string[] = []
		page.on('pageerror', err => {
			if (!/failed_to_load_clerk/i.test(`${err.message} ${(err as { code?: string }).code ?? ''}`)) {
				errors.push(err.stack ?? err.message)
			}
		})
		await page.route('https://clerk.example.invalid/**', route => route.abort())
		await use(page)
		if (errors.length > 0) throw new Error(`Erreurs JavaScript dans la page :\n${errors.join('\n')}`)
	},
})
export { expect } from '@playwright/test'

export type Account = { clerkId: string; email: string; firstName: string }

/** Ouvre une session Clerk valide pour un nouveau compte ; avec un rôle, le compte existe déjà dans PocketBase. */
export async function signIn(page: Page, firstName: string, role?: 'teacher' | 'parent'): Promise<Account> {
	const clerkId = `user_${uid()}`
	const email = `${clerkId}@example.invalid`
	const res = await fetch(`${FAUX_SERVICES}/test/comptes`, {
		method: 'POST',
		body: JSON.stringify({ id: clerkId, email, firstName, lastName: 'Essai' }),
	})
	const { token } = (await res.json()) as { token: string }
	if (role) {
		await pb.collection('users').create({ clerk_id: clerkId, email, first_name: firstName, last_name: 'Essai', role })
	}
	const url = process.env.APP_URL ?? 'http://127.0.0.1:3000'
	await page.context().clearCookies()
	await page.context().addCookies([
		{ name: '__session', value: token, url },
		{ name: '__client_uat', value: '1000', url },
	])
	return { clerkId, email, firstName }
}

/** Réunion ouverte avec un créneau le 12 juin 2099 à 17:00 (heure de Paris). */
export async function seedEvent(capacity = 1) {
	const id = uid()
	const teacherEmail = `prof-${id}@example.invalid`
	const teacher = await pb.collection('users').create({
		clerk_id: `user_${id}`,
		email: teacherEmail,
		first_name: 'Camille',
		last_name: 'Prof',
		role: 'teacher',
	})
	const slug = `reunion-${id}`
	const title = `Réunion ${id}`
	const event = await pb
		.collection('events')
		.create({ teacher: teacher.id, title, school: 'École Jules Ferry', slug, status: 'open' })
	await pb.collection('slots').create({
		event: event.id,
		starts_at: '2099-06-12 15:00:00.000Z',
		ends_at: '2099-06-12 15:15:00.000Z',
		capacity,
	})
	return { slug, title, teacherEmail }
}

type SentEmail = { to: string | string[]; subject: string }

export async function emailSubjectsTo(address: string): Promise<string[]> {
	const res = await fetch(`${FAUX_SERVICES}/test/emails`)
	return ((await res.json()) as SentEmail[]).filter(e => [e.to].flat().includes(address)).map(e => e.subject)
}

export async function clerkRole(clerkId: string): Promise<unknown> {
	const res = await fetch(`${FAUX_SERVICES}/test/comptes/${clerkId}`)
	return ((await res.json()) as { publicMetadata: { role?: unknown } }).publicMetadata.role
}
