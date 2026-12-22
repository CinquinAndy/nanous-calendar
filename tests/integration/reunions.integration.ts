import { describe, expect, it } from 'bun:test'
import { NextRequest } from 'next/server'
import { GET as exportPlanning } from '@/app/api/ics/event/[eventId]/route'
import { createEvent as createEventAction, deleteEvent, updateEvent, updateNotifyEmails } from '@/lib/actions/events'
import { sendRecap } from '@/lib/actions/recap'
import { createSlotsForDay, deleteDay, deleteSlot, updateSlotCapacity } from '@/lib/actions/slots'
import type { EventRecord, SlotRecord } from '@/types'
import { book, createEvent, createSlot, createUser, emailsTo, pb, signIn, textOf } from './outils'

const day = { date: '2099-06-12', startTime: '17:00', endTime: '18:00', durationMin: 15, capacity: 2 }

async function slotsOf(event: EventRecord): Promise<SlotRecord[]> {
	return await pb
		.collection('slots')
		.getFullList<SlotRecord>({ filter: pb.filter('event = {:e}', { e: event.id }), sort: 'starts_at' })
}

/** Envoie le formulaire et retourne l'adresse vers laquelle l'action redirige. */
async function submitEvent(title: string): Promise<string> {
	const data = new FormData()
	data.set('title', title)
	data.set('school', 'École Jules Ferry')
	data.set('description', '')
	try {
		const { error } = await createEventAction(null, data)
		return error
	} catch (err) {
		// redirect() de Next lève une erreur dont le digest porte l'adresse
		return String((err as { digest?: string }).digest).split(';')[2] ?? ''
	}
}

describe('réunions', () => {
	it('crée la réunion avec un lien lisible, distinct si le titre existe déjà', async () => {
		const teacher = await createUser('teacher')
		signIn(teacher)
		const suffix = crypto.randomUUID().slice(0, 8)

		const events: EventRecord[] = []
		for (let i = 0; i < 2; i++) {
			const target = await submitEvent(`Réunion d’été ${suffix}`)
			expect(target).toStartWith('/dashboard/reunions/')
			events.push(await pb.collection('events').getOne<EventRecord>(target.split('/').at(-1)!))
		}

		expect(events[0]).toMatchObject({ teacher: teacher.id, status: 'open', slug: `reunion-d-ete-${suffix}` })
		expect(events[1]?.slug).toMatch(new RegExp(`^reunion-d-ete-${suffix}-[a-z0-9]{4}$`))
	})

	it('refuse un titre trop court et un compte parent', async () => {
		signIn(await createUser('teacher'))
		expect(await submitEvent('ab')).toBe('Le titre doit faire au moins 3 caractères')
		signIn(await createUser('parent'))
		expect(await submitEvent('Réunion interdite')).toBe('/sign-in')
	})

	it('réserve modification et suppression à la prof propriétaire', async () => {
		const owner = await createUser('teacher')
		const event = await createEvent(owner)
		const slot = await createSlot(event)
		await book(slot, await createUser('parent'))

		signIn(await createUser('teacher'))
		for (const attempt of [
			updateEvent(event.id, { status: 'closed' }),
			updateNotifyEmails(event.id, ['x@example.invalid']),
			deleteEvent(event.id),
			createSlotsForDay(event.id, day),
			sendRecap(event.id),
		]) {
			expect(await attempt).toEqual({ ok: false, error: 'Réunion introuvable.' })
		}
		expect((await pb.collection('events').getOne<EventRecord>(event.id)).status).toBe('open')

		signIn(owner)
		expect((await updateEvent(event.id, { status: 'closed' })).ok).toBe(true)
		expect((await pb.collection('events').getOne<EventRecord>(event.id)).status).toBe('closed')
		expect((await deleteEvent(event.id)).ok).toBe(true)
		expect(await slotsOf(event)).toEqual([])
	})
})

describe('créneaux', () => {
	it('crée la journée en heure de Paris, été comme hiver', async () => {
		const teacher = await createUser('teacher')
		const event = await createEvent(teacher)
		signIn(teacher)

		expect(await createSlotsForDay(event.id, day)).toEqual({ ok: true, data: { count: 4 } })
		expect((await createSlotsForDay(event.id, { ...day, date: '2099-01-15' })).ok).toBe(true)

		const slots = await slotsOf(event)
		expect(slots.map(s => s.starts_at)).toEqual([
			'2099-01-15 16:00:00.000Z',
			'2099-01-15 16:15:00.000Z',
			'2099-01-15 16:30:00.000Z',
			'2099-01-15 16:45:00.000Z',
			'2099-06-12 15:00:00.000Z',
			'2099-06-12 15:15:00.000Z',
			'2099-06-12 15:30:00.000Z',
			'2099-06-12 15:45:00.000Z',
		])
		expect(slots.every(s => s.capacity === 2)).toBe(true)
	})

	it('refuse un chevauchement, accepte une plage qui commence quand l’autre finit', async () => {
		const teacher = await createUser('teacher')
		const event = await createEvent(teacher)
		signIn(teacher)
		await createSlotsForDay(event.id, day)

		expect((await createSlotsForDay(event.id, { ...day, startTime: '17:50', endTime: '18:20' })).ok).toBe(false)
		expect(await slotsOf(event)).toHaveLength(4)
		expect((await createSlotsForDay(event.id, { ...day, startTime: '18:00', endTime: '18:30' })).ok).toBe(true)
		expect(await slotsOf(event)).toHaveLength(6)
	})

	it('protège les créneaux réservés (capacité, suppression du créneau, de la journée)', async () => {
		const teacher = await createUser('teacher')
		const event = await createEvent(teacher)
		signIn(teacher)
		await createSlotsForDay(event.id, day)
		const [booked, free] = await slotsOf(event)
		await book(booked!, await createUser('parent'))
		await book(booked!, await createUser('parent'))

		expect((await updateSlotCapacity(booked!.id, 1)).ok).toBe(false)
		expect((await updateSlotCapacity(booked!.id, 3)).ok).toBe(true)
		expect((await deleteSlot(booked!.id)).ok).toBe(false)
		expect((await deleteSlot(free!.id)).ok).toBe(true)
		expect(await deleteDay(event.id, day.date)).toEqual({ ok: true, data: { deleted: 2, kept: 1 } })
		expect((await slotsOf(event)).map(s => [s.id, s.capacity])).toEqual([[booked!.id, 3]])
	})
})

describe('récapitulatif et export du planning', () => {
	it('part à la prof et aux emails de suivi, et s’exporte en .ics', async () => {
		const teacher = await createUser('teacher')
		const event = await createEvent(teacher)
		signIn(teacher)
		expect(await updateNotifyEmails(event.id, ['Direction@example.invalid', 'direction@example.invalid'])).toEqual({
			ok: true,
			data: ['direction@example.invalid'],
		})
		expect((await sendRecap(event.id)).ok).toBe(false) // rien à récapituler

		const slot = await createSlot(event, { capacity: 2 })
		const parent = await createUser('parent', { contact_email: `contact-${event.id}@example.invalid` })
		const booking = await book(slot, parent, 'Léo Martin')
		await book(slot, await createUser('parent'), 'Zoé Petit')
		expect(await sendRecap(event.id)).toEqual({ ok: true, data: { totalBookings: 2, recipients: 2 } })

		const [recap] = await emailsTo(teacher.email)
		expect(recap?.cc).toEqual(['direction@example.invalid'])
		const text = textOf(recap!)
		for (const expected of [
			'vendredi 12 juin 2099',
			'17:00 – 17:15',
			'Léo Martin',
			'Zoé Petit',
			parent.contact_email,
		]) {
			expect(text).toContain(expected)
		}

		const planning = (query = '') =>
			exportPlanning(new NextRequest(`http://127.0.0.1/api/ics/event/${event.id}${query}`), {
				params: Promise.resolve({ eventId: event.id }),
			})
		const res = await planning('?day=2099-06-12')
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('text/calendar')
		const ics = await res.text()
		expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2)
		expect(ics).toContain(`UID:teacher-${booking.id}@maitresse-nanou.fr`)
		expect((await planning('?day=2099-06-13')).status).toBe(404)

		signIn(await createUser('teacher'))
		expect((await planning()).status).toBe(404)
		signIn(null)
		expect((await planning()).status).toBe(401)
	})
})
