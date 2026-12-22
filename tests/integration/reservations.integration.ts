import { afterEach, describe, expect, it } from 'bun:test'
import { cancelBooking, createBooking } from '@/lib/actions/bookings'
import type { BookingRecord } from '@/types'
import { book, confirmedBookings, createEvent, createSlot, createUser, emailsTo, pb, signIn, textOf } from './outils'

const form = { childName: 'Léo Martin', comment: 'Parler de la lecture' }

async function meeting(capacity = 1) {
	const teacher = await createUser('teacher')
	const event = await createEvent(teacher)
	const slot = await createSlot(event, { capacity })
	return { teacher, event, slot }
}

describe('createBooking', () => {
	it('enregistre le rendez-vous puis prévient le parent et la prof', async () => {
		const { teacher, event, slot } = await meeting()
		const parent = await createUser('parent')
		signIn(parent)

		const result = await createBooking(slot.id, { childName: '  Léo Martin ', comment: form.comment })

		if (!result.ok) throw new Error(result.error)
		expect(result.data.emailSent).toBe(true)
		const saved = await pb.collection('bookings').getOne<BookingRecord>(result.data.bookingId)
		expect(saved).toMatchObject({
			slot: slot.id,
			event: event.id,
			parent: parent.id,
			child_name: 'Léo Martin',
			comment: form.comment,
			status: 'confirmed',
		})

		const [confirmation] = await emailsTo(parent.email)
		expect(confirmation?.subject).toBe('Rendez-vous confirmé — Réunion CM2')
		expect(confirmation?.reply_to).toBe(teacher.email)
		expect(textOf(confirmation!)).toContain('vendredi 12 juin 2099 à 17:00')
		expect(textOf(confirmation!)).toContain('Léo Martin')
		const ics = Buffer.from(confirmation!.attachments![0]!.content, 'base64').toString()
		expect(ics).toContain('DTSTART:20990612T150000Z')
		expect(ics).toContain('DTEND:20990612T151500Z')

		const [notification] = await emailsTo(teacher.email)
		expect(notification?.subject).toBe('Nouvelle réservation — Léo Martin (Réunion CM2)')
		expect(notification?.reply_to).toBe(parent.email)
		expect(textOf(notification!)).toContain(form.comment)
	})

	it('refuse un créneau complet', async () => {
		const { slot } = await meeting()
		await book(slot, await createUser('parent'))
		signIn(await createUser('parent'))

		expect(await createBooking(slot.id, form)).toEqual({
			ok: false,
			error: 'Ce créneau est complet, choisissez-en un autre.',
		})
		expect(await confirmedBookings(slot)).toHaveLength(1)
	})

	it('laisse plusieurs familles sur un créneau jusqu’à sa capacité', async () => {
		const { slot } = await meeting(2)
		for (const expected of [true, true, false]) {
			signIn(await createUser('parent'))
			expect((await createBooking(slot.id, form)).ok).toBe(expected)
		}
		expect(await confirmedBookings(slot)).toHaveLength(2)
	})

	describe('course entre deux familles', () => {
		const realFetch = globalThis.fetch
		afterEach(() => {
			globalThis.fetch = realFetch
		})

		it('retire la réservation arrivée après que le créneau s’est rempli', async () => {
			const { slot } = await meeting()
			const faster = await createUser('parent')
			const slower = await createUser('parent')
			signIn(slower)
			// L'autre famille réserve juste après la vérification de capacité, juste avant notre insertion
			let raced = false
			globalThis.fetch = Object.assign(
				async (...args: Parameters<typeof fetch>) => {
					if (!raced && args[1]?.method === 'POST' && String(args[0]).includes('/collections/bookings/records')) {
						raced = true
						await book(slot, faster, 'Zoé Rapide')
						await Bun.sleep(5)
					}
					return await realFetch(...args)
				},
				{ preconnect: realFetch.preconnect }
			)

			const result = await createBooking(slot.id, form)

			expect(raced).toBe(true)
			expect(result).toEqual({
				ok: false,
				error: 'Ce créneau vient d’être complété par une autre famille, choisissez-en un autre.',
			})
			expect((await confirmedBookings(slot)).map(b => b.child_name)).toEqual(['Zoé Rapide'])
		})
	})

	it('refuse une deuxième réservation sur la même réunion, puis l’accepte après annulation', async () => {
		const { event, slot } = await meeting()
		const other = await createSlot(event, {
			starts_at: '2099-06-12 16:00:00.000Z',
			ends_at: '2099-06-12 16:15:00.000Z',
		})
		signIn(await createUser('parent'))
		const first = await createBooking(slot.id, form)
		if (!first.ok) throw new Error(first.error)

		const second = await createBooking(other.id, form)
		expect(second.ok).toBe(false)
		expect(await confirmedBookings(other)).toHaveLength(0)

		expect(await cancelBooking(first.data.bookingId)).toEqual({ ok: true, data: undefined })
		expect((await createBooking(other.id, form)).ok).toBe(true)
	})

	it('refuse réunion fermée, créneau passé, créneau disparu, nom vide et visiteur non connecté', async () => {
		const teacher = await createUser('teacher')
		const closed = await createSlot(await createEvent(teacher, { status: 'closed' }))
		const open = await createEvent(teacher)
		const past = await createSlot(open, {
			starts_at: '2020-06-12 15:00:00.000Z',
			ends_at: '2020-06-12 15:15:00.000Z',
		})
		const free = await createSlot(open)
		signIn(await createUser('parent'))

		expect(await createBooking(closed.id, form)).toMatchObject({ ok: false, error: expect.stringContaining('fermées') })
		expect(await createBooking(past.id, form)).toMatchObject({ ok: false, error: expect.stringContaining('passé') })
		expect(await createBooking('introuvable0000', form)).toMatchObject({
			ok: false,
			error: 'Ce créneau n’existe plus.',
		})
		expect(await createBooking(free.id, { childName: '   ', comment: '' })).toMatchObject({
			ok: false,
			error: 'Indiquez le prénom et le nom de votre enfant',
		})
		signIn(null)
		expect((await createBooking(free.id, form)).ok).toBe(false)
		expect(await confirmedBookings(free)).toHaveLength(0)
	})
})

describe('cancelBooking', () => {
	it('est refusée à une autre famille et à une autre prof', async () => {
		const { slot } = await meeting()
		const booking = await book(slot, await createUser('parent'))
		for (const stranger of [await createUser('parent'), await createUser('teacher')]) {
			signIn(stranger)
			expect(await cancelBooking(booking.id)).toEqual({ ok: false, error: 'Réservation introuvable.' })
		}
		expect(await confirmedBookings(slot)).toHaveLength(1)
	})

	it('est permise à la prof de la réunion et libère la place sans effacer la trace', async () => {
		const { teacher, slot } = await meeting()
		const booking = await book(slot, await createUser('parent'))
		signIn(teacher)
		expect((await cancelBooking(booking.id)).ok).toBe(true)

		expect(await confirmedBookings(slot)).toHaveLength(0)
		const kept = await pb.collection('bookings').getOne<BookingRecord>(booking.id)
		expect(kept.status).toBe('cancelled')
		expect(kept.cancelled_at).not.toBe('')
	})
})
