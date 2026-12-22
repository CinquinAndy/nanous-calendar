import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'
import { POST } from '@/app/webhooks/route'
import { findUserByClerkId } from '@/lib/users'
import { book, confirmedBookings, createEvent, createSlot, createUser, pb } from './outils'

/** Signe comme Svix, l'expéditeur des webhooks Clerk : la vraie vérification du SDK tourne derrière. */
function webhook(type: string, data: Record<string, unknown>, { tampered = false } = {}): NextRequest {
	const body = JSON.stringify({ object: 'event', type, data })
	const id = `msg_${crypto.randomUUID()}`
	const timestamp = String(Math.floor(Date.now() / 1000))
	const key = Buffer.from(process.env.CLERK_WEBHOOK_SIGNING_SECRET!.replace('whsec_', ''), 'base64')
	const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')
	return new NextRequest('http://127.0.0.1/webhooks', {
		method: 'POST',
		headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` },
		body: tampered ? body.replace('Alex', 'Eve') : body,
	})
}

function clerkUser(id: string, fields: Record<string, unknown> = {}) {
	return {
		id,
		first_name: 'Alex',
		last_name: 'Parent',
		primary_email_address_id: 'idn_2',
		email_addresses: [
			{ id: 'idn_1', email_address: 'ancienne@example.invalid' },
			{ id: 'idn_2', email_address: `${id}@example.invalid` },
		],
		public_metadata: {},
		...fields,
	}
}

const newId = () => `user_${crypto.randomUUID().slice(0, 8)}`

describe('webhook Clerk', () => {
	it('crée puis met à jour le compte, sans doublon ni perte du rôle choisi', async () => {
		const id = newId()
		expect((await POST(webhook('user.created', clerkUser(id)))).status).toBe(200)
		const created = await findUserByClerkId(pb, id)
		expect(created).toMatchObject({ email: `${id}@example.invalid`, first_name: 'Alex', role: '' })

		await pb.collection('users').update(created!.id, { role: 'parent' })
		expect((await POST(webhook('user.updated', clerkUser(id, { first_name: 'Alexandra' })))).status).toBe(200)
		const all = await pb.collection('users').getFullList({ filter: pb.filter('clerk_id = {:id}', { id }) })
		expect(all).toHaveLength(1)
		expect(all[0]).toMatchObject({ id: created!.id, first_name: 'Alexandra', role: 'parent' })
	})

	it('refuse un contenu modifié après signature', async () => {
		const id = newId()
		expect((await POST(webhook('user.created', clerkUser(id), { tampered: true }))).status).toBe(400)
		expect(await findUserByClerkId(pb, id)).toBeNull()
	})

	it('supprime le compte et libère ses créneaux', async () => {
		const parent = await createUser('parent')
		const slot = await createSlot(await createEvent(await createUser('teacher')))
		await book(slot, parent)

		expect((await POST(webhook('user.deleted', { id: parent.clerk_id, deleted: true }))).status).toBe(200)
		expect(await findUserByClerkId(pb, parent.clerk_id)).toBeNull()
		expect(await confirmedBookings(slot)).toHaveLength(0)
	})
})
