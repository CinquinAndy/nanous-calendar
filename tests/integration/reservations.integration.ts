import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { cancelBooking, createBooking } from '@/lib/actions/bookings'
import { isUniqueViolation } from '@/lib/pb-errors'
import type { BookingRecord, SlotRecord, UserRecord } from '@/types'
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

	describe('course entre familles', () => {
		const realFetch = globalThis.fetch
		afterEach(() => {
			globalThis.fetch = realFetch
		})

		function aroundInsert(around: (insert: () => Promise<Response>) => Promise<Response>) {
			globalThis.fetch = Object.assign(
				(...args: Parameters<typeof fetch>) => {
					const insert = () => realFetch(...args)
					const isInsert = args[1]?.method === 'POST' && String(args[0]).includes('/collections/bookings/records')
					return isInsert ? around(insert) : insert()
				},
				{ preconnect: realFetch.preconnect }
			)
		}

		/** Exécute `before` juste avant chaque insertion : après nos vérifications, avant notre écriture. */
		function beforeInsert(before: () => Promise<unknown>) {
			aroundInsert(async insert => {
				await before()
				return await insert()
			})
		}

		/** Exécute `after` juste après chaque insertion : avant notre vérification finale. */
		function afterInsert(after: () => Promise<unknown>) {
			aroundInsert(async insert => {
				const response = await insert()
				await after()
				return response
			})
		}

		/** Retient les insertions jusqu'à ce que `count` familles aient toutes vu le créneau libre. */
		function insertTogether(count: number) {
			const gate = Promise.withResolvers<void>()
			let waiting = 0
			beforeInsert(async () => {
				if (++waiting >= count) gate.resolve()
				await gate.promise
			})
		}

		async function bookAs(parents: UserRecord[], slot: SlotRecord) {
			// La session est lue dès l'appel : chaque réservation garde sa famille
			return await Promise.all(
				parents.map(parent => {
					signIn(parent)
					return createBooking(slot.id, form)
				})
			)
		}

		const newParents = (count: number) => Promise.all(Array.from({ length: count }, () => createUser('parent')))
		const justTaken = {
			ok: false,
			error: 'Ce créneau vient d’être complété par une autre famille, choisissez-en un autre.',
		} as const

		it('la base refuse la même place à deux écritures simultanées', async () => {
			const { slot } = await meeting()
			const parents = await newParents(2)

			const writes = await Promise.allSettled(parents.map(parent => book(slot, parent, 'Léo Martin', 1)))

			expect(writes.map(w => w.status).sort()).toEqual(['fulfilled', 'rejected'])
			const refused = writes.find(w => w.status === 'rejected')
			expect(isUniqueViolation(refused?.reason, 'seat')).toBe(true)
			expect(await confirmedBookings(slot)).toHaveLength(1)
		})

		it('deux familles en même temps sur la dernière place : une seule l’obtient, l’autre a un message clair', async () => {
			const { slot } = await meeting()
			const parents = await newParents(2)
			insertTogether(2)

			const results = await bookAs(parents, slot)

			expect(results.filter(r => r.ok)).toHaveLength(1)
			expect(results.find(r => !r.ok)).toEqual(justTaken)
			expect(await confirmedBookings(slot)).toHaveLength(1)
		})

		it('six familles en même temps sur trois places : trois exactement les obtiennent', async () => {
			const { slot } = await meeting(3)
			const parents = await newParents(6)
			insertTogether(6)

			const results = await bookAs(parents, slot)

			expect(results.filter(r => r.ok)).toHaveLength(3)
			expect(results.filter(r => !r.ok)).toEqual([justTaken, justTaken, justTaken])
			expect((await confirmedBookings(slot)).map(b => b.seat).sort()).toEqual([1, 2, 3])
		})

		it('un double envoi de la même famille ne lui dit pas qu’une autre famille a pris la place', async () => {
			const { slot } = await meeting()
			const parent = await createUser('parent')
			insertTogether(2)

			const results = await bookAs([parent, parent], slot)

			expect(results.filter(r => r.ok)).toHaveLength(1)
			expect(results.find(r => !r.ok)).toMatchObject({ error: expect.stringContaining('déjà un rendez-vous') })
			expect(await confirmedBookings(slot)).toHaveLength(1)
		})

		it('se retire si une réservation sans numéro de place est arrivée avant', async () => {
			const { slot } = await meeting()
			const [faster, slower] = await newParents(2)
			signIn(slower!)
			let raced = false
			beforeInsert(async () => {
				if (raced) return
				raced = true
				await book(slot, faster!, 'Zoé Rapide')
				await Bun.sleep(5)
			})

			expect(await createBooking(slot.id, form)).toEqual(justTaken)
			expect((await confirmedBookings(slot)).map(b => b.child_name)).toEqual(['Zoé Rapide'])
		})

		it('créneau supprimé pendant la validation : message clair, et le refus reste dans le journal', async () => {
			const { slot } = await meeting()
			signIn(await createUser('parent'))
			beforeInsert(() => pb.collection('slots').delete(slot.id))
			const log = spyOn(console, 'error').mockImplementation(() => {})

			const result = await createBooking(slot.id, form)
			const logged = log.mock.calls.flat().join('\n')
			log.mockRestore()

			expect(result).toMatchObject({ ok: false, error: expect.stringContaining('n’a pas pu être enregistrée') })
			expect(logged).toContain('validation_missing_rel_records')
			expect(logged).not.toContain(form.childName)
		})

		it('créneau supprimé juste après l’écriture : message clair', async () => {
			const { slot } = await meeting()
			signIn(await createUser('parent'))
			afterInsert(() => pb.collection('slots').delete(slot.id))

			expect(await createBooking(slot.id, form)).toEqual({ ok: false, error: 'Ce créneau n’existe plus.' })
			expect(await confirmedBookings(slot)).toHaveLength(0)
		})

		it('se retire si la prof a baissé la capacité pendant la réservation', async () => {
			const { slot } = await meeting(2)
			await book(slot, await createUser('parent'), 'Zoé Rapide', 1)
			signIn(await createUser('parent'))
			beforeInsert(() => pb.collection('slots').update(slot.id, { capacity: 1 }))

			expect(await createBooking(slot.id, form)).toEqual(justTaken)
			expect((await confirmedBookings(slot)).map(b => b.child_name)).toEqual(['Zoé Rapide'])
		})
	})

	it('compte les réservations sans numéro de place et reprend une place annulée', async () => {
		const { slot } = await meeting(3)
		await book(slot, await createUser('parent'))
		const first = await createUser('parent')
		for (const parent of [first, await createUser('parent')]) {
			signIn(parent)
			expect((await createBooking(slot.id, form)).ok).toBe(true)
		}
		const latecomer = await createUser('parent')
		signIn(latecomer)
		expect((await createBooking(slot.id, form)).ok).toBe(false)

		signIn(first)
		const mine = (await confirmedBookings(slot)).find(b => b.parent === first.id)!
		expect((await cancelBooking(mine.id)).ok).toBe(true)
		signIn(latecomer)
		expect((await createBooking(slot.id, form)).ok).toBe(true)
		expect((await confirmedBookings(slot)).map(b => b.seat).sort()).toEqual([0, 1, 2])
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
