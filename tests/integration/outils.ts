import { createPb } from '@/lib/pocketbase'
import type { BookingRecord, EventRecord, SlotRecord, UserRecord, UserRole } from '@/types'
import { session } from './session'

export const pb = createPb()

const uid = () => crypto.randomUUID().slice(0, 8)

/** Un compte neuf par appel : les limites d'appels en mémoire et les données ne se mélangent pas. */
export async function createUser(role: UserRole, fields: Partial<UserRecord> = {}): Promise<UserRecord> {
	const id = uid()
	return await pb.collection('users').create<UserRecord>({
		clerk_id: `user_${id}`,
		email: `${role}-${id}@example.invalid`,
		first_name: role === 'teacher' ? 'Camille' : 'Alex',
		last_name: role === 'teacher' ? 'Prof' : 'Parent',
		role,
		...fields,
	})
}

export function signIn(user: UserRecord | null) {
	session.clerkId = user?.clerk_id ?? null
}

export async function createEvent(teacher: UserRecord, fields: Partial<EventRecord> = {}): Promise<EventRecord> {
	return await pb.collection('events').create<EventRecord>({
		teacher: teacher.id,
		title: 'Réunion CM2',
		school: 'École Jules Ferry',
		slug: `reunion-${uid()}`,
		status: 'open',
		...fields,
	})
}

/** Créneau du 12 juin 2099, 17:00 – 17:15 à Paris (heure d'été) sauf indication contraire. */
export async function createSlot(event: EventRecord, fields: Partial<SlotRecord> = {}): Promise<SlotRecord> {
	return await pb.collection('slots').create<SlotRecord>({
		event: event.id,
		starts_at: '2099-06-12 15:00:00.000Z',
		ends_at: '2099-06-12 15:15:00.000Z',
		capacity: 1,
		...fields,
	})
}

/** Réservation écrite directement en base. seat 0 : comme celles d'avant le numéro de place. */
export async function book(
	slot: SlotRecord,
	parent: UserRecord,
	childName = 'Léo Martin',
	seat = 0
): Promise<BookingRecord> {
	return await pb.collection('bookings').create<BookingRecord>({
		slot: slot.id,
		event: slot.event,
		parent: parent.id,
		child_name: childName,
		status: 'confirmed',
		seat,
	})
}

export async function confirmedBookings(slot: SlotRecord): Promise<BookingRecord[]> {
	return await pb.collection('bookings').getFullList<BookingRecord>({
		filter: pb.filter('slot = {:slot} && status = "confirmed"', { slot: slot.id }),
	})
}

export type SentEmail = {
	to: string | string[]
	cc?: string[]
	reply_to?: string
	subject: string
	html: string
	attachments?: { filename: string; content: string }[]
}

/** Emails reçus par le faux Resend pour ce destinataire (attend le premier : l'envoi à la prof est en tâche de fond). */
export async function emailsTo(address: string): Promise<SentEmail[]> {
	for (let attempt = 0; attempt < 50; attempt++) {
		const res = await fetch(`${process.env.RESEND_BASE_URL}/test/emails`)
		const found = ((await res.json()) as SentEmail[]).filter(email => [email.to].flat().includes(address))
		if (found.length > 0) return found
		await Bun.sleep(100)
	}
	return []
}

/** Texte visible d'un email : balises et commentaires de React retirés. */
export function textOf(email: SentEmail): string {
	return email.html
		.replace(/<!--.*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
}
