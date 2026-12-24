'use server'

import { revalidatePath } from 'next/cache'
import type { ClientResponseError } from 'pocketbase'
import { z } from 'zod'
import { toDate } from '@/lib/datetime'
import { sendBookingConfirmation } from '@/lib/email'
import { logError, logInfo } from '@/lib/log'
import { isPbError, isUniqueViolation } from '@/lib/pb-errors'
import { createPb } from '@/lib/pocketbase'
import { RATE_LIMIT_MESSAGE, rateLimit } from '@/lib/rate-limit'
import { queueTeacherBookingNotification } from '@/lib/teacher-notify'
import { ensureUser } from '@/lib/users'
import type { ActionResult, BookingRecord, EventRecord, SlotRecord, UserRecord } from '@/types'

const bookingSchema = z.object({
	childName: z.string().trim().min(1, 'Indiquez le prénom et le nom de votre enfant').max(100, 'Nom trop long'),
	comment: z.string().trim().max(500, 'Commentaire trop long (500 caractères max)'),
})

export type BookingFormInput = z.infer<typeof bookingSchema>

const SLOT_GONE = 'Ce créneau n’existe plus.'
const SLOT_JUST_TAKEN = 'Ce créneau vient d’être complété par une autre famille, choisissez-en un autre.'
const BOOKING_REFUSED =
	'La réservation n’a pas pu être enregistrée : ce créneau n’est peut-être plus disponible. Choisissez-en un autre ou réessayez.'

/**
 * Réserve un créneau. PocketBase n'a pas de transactions REST : ce sont deux index
 * uniques partiels (status=confirmed) qui garantissent côté base une seule famille par
 * place (slot, seat) et une seule réservation active par parent et par réunion (event, parent).
 */
export async function createBooking(
	slotId: string,
	input: BookingFormInput
): Promise<ActionResult<{ bookingId: string; emailSent: boolean }>> {
	const user = await ensureUser()
	if (!user) return { ok: false, error: 'Connectez-vous pour réserver un créneau.' }
	if (!rateLimit(`booking:${user.id}`, { limit: 8, windowMs: 60_000 })) {
		return { ok: false, error: RATE_LIMIT_MESSAGE }
	}

	const parsed = bookingSchema.safeParse(input)
	if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Données invalides' }

	const pb = createPb()

	let slot: SlotRecord
	let event: EventRecord
	try {
		slot = await pb.collection('slots').getOne<SlotRecord>(slotId)
		event = await pb.collection('events').getOne<EventRecord>(slot.event)
	} catch (err) {
		if (isPbError(err, 404)) {
			return { ok: false, error: SLOT_GONE }
		}
		throw err
	}

	if (event.status !== 'open') {
		return { ok: false, error: 'Les réservations sont fermées pour cette réunion.' }
	}
	if (toDate(slot.starts_at).getTime() <= Date.now()) {
		return { ok: false, error: 'Ce créneau est déjà passé.' }
	}

	// Chaque famille prend la plus petite place libre ; l'index unique (slot, seat) n'en accepte
	// qu'une par place. Un refus veut dire que la place vient d'être prise : on relit et on
	// essaie la suivante, au plus `capacity` fois.
	let booking: BookingRecord | null = null
	for (let attempt = 0; attempt <= slot.capacity && !booking; attempt++) {
		// Déjà une réservation active sur cette réunion ?
		const existing = await pb.collection('bookings').getList<BookingRecord>(1, 1, {
			filter: pb.filter('event = {:event} && parent = {:parent} && status = "confirmed"', {
				event: event.id,
				parent: user.id,
			}),
		})
		if (existing.totalItems > 0) {
			return {
				ok: false,
				error: 'Vous avez déjà un rendez-vous pour cette réunion. Annulez-le d’abord pour en choisir un autre.',
			}
		}

		const confirmed = await pb.collection('bookings').getFullList<BookingRecord>({
			filter: pb.filter('slot = {:slot} && status = "confirmed"', { slot: slotId }),
			fields: 'id,seat',
		})
		// On compte toutes les réservations, y compris celles sans numéro de place
		if (confirmed.length >= slot.capacity) {
			if (attempt === 0) return { ok: false, error: 'Ce créneau est complet, choisissez-en un autre.' }
			break
		}
		const taken = new Set(confirmed.map(b => b.seat))
		let seat = 1
		while (taken.has(seat)) seat++

		try {
			booking = await pb.collection('bookings').create<BookingRecord>({
				slot: slotId,
				event: event.id,
				parent: user.id,
				child_name: parsed.data.childName,
				comment: parsed.data.comment,
				status: 'confirmed',
				seat,
			})
		} catch (err) {
			if (isUniqueViolation(err, 'seat')) continue
			// Course avec une autre réservation du même parent
			if (isUniqueViolation(err, 'parent')) {
				return { ok: false, error: 'Vous avez déjà un rendez-vous pour cette réunion.' }
			}
			if (!isPbError(err, 400)) throw err
			// Autre refus de la base, par exemple un créneau supprimé pendant la validation.
			// Le détail ne contient que des noms de champs et des codes, aucune donnée saisie.
			const { data } = (err as ClientResponseError).response
			logError('booking', 'réservation refusée par la base', { slotId, data })
			revalidatePath(`/r/${event.slug}`)
			return { ok: false, error: BOOKING_REFUSED }
		}
	}
	if (!booking) {
		revalidatePath(`/r/${event.slug}`)
		return { ok: false, error: SLOT_JUST_TAKEN }
	}

	// Filet pour ce que l'index ne voit pas : une réservation sans numéro de place écrite au même
	// moment par une ancienne version de l'appli, l'index pas encore posé sur la base, ou un créneau
	// que la prof vient de modifier (capacité relue ici) ou de supprimer.
	let capacity = 0
	try {
		capacity = (await pb.collection('slots').getOne<SlotRecord>(slotId)).capacity
	} catch (err) {
		if (!isPbError(err, 404)) throw err
	}
	const all = await pb.collection('bookings').getFullList<BookingRecord>({
		filter: pb.filter('slot = {:slot} && status = "confirmed"', { slot: slotId }),
		sort: 'created,id',
		fields: 'id',
	})
	const rank = all.findIndex(b => b.id === booking.id) + 1
	if (rank === 0 || rank > capacity) {
		logInfo('booking', 'course perdue sur le créneau, auto-suppression', { slotId, rank, capacity })
		try {
			await pb.collection('bookings').delete(booking.id)
		} catch (err) {
			// Déjà effacée avec le créneau
			if (!isPbError(err, 404)) throw err
		}
		revalidatePath(`/r/${event.slug}`)
		return { ok: false, error: capacity === 0 ? SLOT_GONE : SLOT_JUST_TAKEN }
	}

	// Emails non bloquants : confirmation immédiate au parent ; notification prof
	// via la file anti-rafale (envoi immédiat si isolée, groupé si plusieurs
	// familles réservent en même temps)
	let emailSent = false
	try {
		const teacher = await pb.collection('users').getOne<UserRecord>(event.teacher)
		const common = { parent: user, teacher, event, slot, childName: parsed.data.childName, bookingId: booking.id }
		emailSent = await sendBookingConfirmation(common)
		queueTeacherBookingNotification({ ...common, comment: parsed.data.comment })
	} catch (err) {
		console.error('Emails de confirmation non envoyés:', err)
	}

	revalidatePath(`/r/${event.slug}`)
	revalidatePath('/mes-reservations')
	return { ok: true, data: { bookingId: booking.id, emailSent } }
}

/** Annulation par le parent propriétaire OU par la prof de la réunion. */
export async function cancelBooking(bookingId: string): Promise<ActionResult> {
	const user = await ensureUser()
	if (!user) return { ok: false, error: 'Connectez-vous pour annuler.' }
	if (!rateLimit(`cancel:${user.id}`, { limit: 15, windowMs: 60_000 })) {
		return { ok: false, error: RATE_LIMIT_MESSAGE }
	}

	const pb = createPb()

	let booking: BookingRecord
	try {
		booking = await pb.collection('bookings').getOne<BookingRecord>(bookingId, { expand: 'event' })
	} catch (err) {
		if (isPbError(err, 404)) {
			return { ok: false, error: 'Réservation introuvable.' }
		}
		throw err
	}

	const event = booking.expand?.event
	const isOwner = booking.parent === user.id
	const isTeacher = event?.teacher === user.id
	if (!isOwner && !isTeacher) return { ok: false, error: 'Réservation introuvable.' }

	if (booking.status === 'cancelled') return { ok: true, data: undefined }

	await pb.collection('bookings').update(bookingId, {
		status: 'cancelled',
		cancelled_at: new Date().toISOString(),
	})

	if (event) {
		revalidatePath(`/r/${event.slug}`)
		revalidatePath(`/dashboard/reunions/${event.id}`)
	}
	revalidatePath('/mes-reservations')
	return { ok: true, data: undefined }
}
