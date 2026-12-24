import 'server-only'
import type { ReactNode } from 'react'
import { Resend } from 'resend'
import BookingConfirmationEmail from '@/emails/booking-confirmation'
import EventRecapEmail from '@/emails/event-recap'
import TeacherBookingDigestEmail, { type DigestEntry } from '@/emails/teacher-booking-digest'
import TeacherBookingNotificationEmail from '@/emails/teacher-booking-notification'
import { buildIcs, CALENDAR_TAG, googleCalendarUrl } from '@/lib/calendar'
import { formatParisDateTime } from '@/lib/datetime'
import { env } from '@/lib/env'
import { logError } from '@/lib/log'
import { type RateLimitOptions, rateLimit } from '@/lib/rate-limit'
import type { EventRecord, SlotRecord, UserRecord } from '@/types'

const HOUR_MS = 60 * 60_000
/** Un parent reçoit un email par réservation : 10 d'affilée, puis un toutes les 6 minutes. */
const PARENT_LIMIT: RateLimitOptions = { limit: 10, windowMs: HOUR_MS }
/** La prof et ses adresses de suivi : 30 d'affilée, puis un toutes les 2 minutes (les rafales sont déjà groupées). */
const TEACHER_LIMIT: RateLimitOptions = { limit: 30, windowMs: HOUR_MS }

type Email = {
	to: string
	cc?: string[]
	replyTo?: string
	subject: string
	react: ReactNode
	attachments?: { filename: string; content: string }[]
}

/**
 * Seul point d'envoi, limité par heure, par adresse et par compte. Une copie au-delà de sa limite
 * est retirée. Retourne le nombre de destinataires servis, 0 si la limite bloque l'envoi.
 */
async function sendEmail(
	account: UserRecord,
	limit: RateLimitOptions,
	{ to, cc = [], ...email }: Email
): Promise<number> {
	const allowed = (key: string) => rateLimit(`email:${limit.limit}:${key}`, limit)
	if (!allowed(account.id) || !allowed(to.toLowerCase())) {
		logError('email', 'limite par heure atteinte, email non envoyé', { userId: account.id })
		return 0
	}
	const allowedCc = cc.filter(address => allowed(address.toLowerCase()))
	const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
		...email,
		from: env.EMAIL_FROM,
		to,
		cc: allowedCc.length > 0 ? allowedCc : undefined,
	})
	if (error) throw error
	return 1 + allowedCc.length
}

/**
 * Email de confirmation au parent : récap + bouton Google Calendar + .ics joint.
 * Ne lève jamais : la réservation reste valide même si l'envoi échoue (retour false).
 */
export async function sendBookingConfirmation({
	parent,
	teacher,
	event,
	slot,
	childName,
	bookingId,
}: {
	parent: UserRecord
	teacher: UserRecord
	event: EventRecord
	slot: SlotRecord
	childName: string
	bookingId: string
}): Promise<boolean> {
	try {
		const teacherName = [teacher.first_name, teacher.last_name].filter(Boolean).join(' ') || 'votre enseignant·e'
		const calendarInput = {
			title: `${event.title} — ${childName}`,
			description: `Rendez-vous avec ${teacherName} pour ${childName}.`,
			location: event.school,
			startIso: slot.starts_at,
			endIso: slot.ends_at,
			uid: bookingId,
		}
		const ics = buildIcs(calendarInput)

		const sent = await sendEmail(parent, PARENT_LIMIT, {
			to: parent.contact_email || parent.email,
			// L'expéditeur ne reçoit rien : une réponse du parent arrive chez la prof
			replyTo: teacher.contact_email || teacher.email,
			subject: `Rendez-vous confirmé — ${event.title}`,
			react: BookingConfirmationEmail({
				parentFirstName: parent.first_name,
				childName,
				eventTitle: event.title,
				school: event.school,
				teacherName,
				dateTimeLabel: formatParisDateTime(slot.starts_at),
				googleCalendarUrl: googleCalendarUrl(calendarInput),
				manageUrl: `${env.NEXT_PUBLIC_APP_URL}/mes-reservations`,
			}),
			attachments: ics ? [{ filename: 'rendez-vous.ics', content: Buffer.from(ics).toString('base64') }] : undefined,
		})
		return sent > 0
	} catch (err) {
		console.error('Envoi email de confirmation échoué:', err)
		return false
	}
}

/**
 * Notification à la prof à chaque nouvelle réservation : infos complètes
 * (élève, parent, commentaire) + Google Calendar + .ics joint. Le titre et
 * l'UID sont identiques à ceux de l'export massif du planning : ré-importer
 * ne crée pas de doublon. Ne lève jamais.
 */
export async function sendTeacherBookingNotification({
	parent,
	teacher,
	event,
	slot,
	childName,
	comment,
	bookingId,
}: {
	parent: UserRecord
	teacher: UserRecord
	event: EventRecord
	slot: SlotRecord
	childName: string
	comment: string
	bookingId: string
}): Promise<boolean> {
	const ccEmails = (event.notify_emails ?? []).slice(0, 5)
	try {
		const parentName = [parent.first_name, parent.last_name].filter(Boolean).join(' ') || 'Parent'
		const parentEmail = parent.contact_email || parent.email
		const calendarInput = teacherCalendarInput({ event, slot, childName, parentName, parentEmail, comment, bookingId })
		const ics = buildIcs(calendarInput)

		const sent = await sendEmail(teacher, TEACHER_LIMIT, {
			to: teacher.contact_email || teacher.email,
			cc: ccEmails,
			replyTo: parentEmail,
			subject: `Nouvelle réservation — ${childName} (${event.title})`,
			react: TeacherBookingNotificationEmail({
				teacherFirstName: teacher.first_name,
				childName,
				parentName,
				parentEmail,
				comment,
				eventTitle: event.title,
				school: event.school,
				dateTimeLabel: formatParisDateTime(slot.starts_at),
				googleCalendarUrl: googleCalendarUrl(calendarInput),
				planningUrl: `${env.NEXT_PUBLIC_APP_URL}/dashboard/reunions/${event.id}`,
			}),
			attachments: ics ? [{ filename: 'rendez-vous.ics', content: Buffer.from(ics).toString('base64') }] : undefined,
		})
		return sent > 0
	} catch (err) {
		console.error('Envoi email prof échoué:', err)
		return false
	}
}

/**
 * Événement calendrier côté prof — format partagé entre l'email unitaire et
 * l'export massif du planning (mêmes UID/titres → pas de doublons à l'import).
 */
export function teacherCalendarInput({
	event,
	slot,
	childName,
	parentName,
	parentEmail,
	comment,
	bookingId,
	updatedIso,
}: {
	event: EventRecord
	slot: SlotRecord
	childName: string
	parentName: string
	parentEmail: string
	comment: string
	bookingId: string
	updatedIso?: string
}) {
	return {
		title: `RDV ${childName} ${CALENDAR_TAG}`,
		description: [
			`${event.title}`,
			`Parent : ${parentName} (${parentEmail})`,
			comment ? `Commentaire : ${comment}` : '',
		]
			.filter(Boolean)
			.join('\n'),
		location: event.school,
		startIso: slot.starts_at,
		endIso: slot.ends_at,
		uid: `teacher-${bookingId}`,
		updatedIso,
	}
}

/**
 * Récapitulatif complet des rendez-vous d'une réunion, envoyé à la prof et
 * aux emails de suivi. Ne lève jamais : retourne le nombre de destinataires servis,
 * 0 si la limite d'emails est atteinte, null si l'envoi a échoué.
 */
export async function sendEventRecap({
	teacher,
	event,
	days,
	totalBookings,
}: {
	teacher: UserRecord
	event: EventRecord
	days: import('@/emails/event-recap').RecapDay[]
	totalBookings: number
}): Promise<number | null> {
	try {
		const teacherName = [teacher.first_name, teacher.last_name].filter(Boolean).join(' ') || 'Enseignant·e'
		const ccEmails = (event.notify_emails ?? []).slice(0, 5)

		return await sendEmail(teacher, TEACHER_LIMIT, {
			to: teacher.contact_email || teacher.email,
			cc: ccEmails,
			subject: `Récapitulatif des rendez-vous — ${event.title}`,
			react: EventRecapEmail({
				eventTitle: event.title,
				school: event.school,
				teacherName,
				totalBookings,
				days,
				planningUrl: `${env.NEXT_PUBLIC_APP_URL}/dashboard/reunions/${event.id}`,
			}),
		})
	} catch (err) {
		console.error('Envoi du récapitulatif échoué:', err)
		return null
	}
}

/**
 * Email groupé à la prof quand plusieurs familles réservent dans la même
 * fenêtre (anti-rafale) : un seul email listant toutes les réservations.
 * Ne lève jamais.
 */
export async function sendTeacherBookingDigest({
	teacher,
	event,
	entries,
}: {
	teacher: UserRecord
	event: EventRecord
	entries: DigestEntry[]
}): Promise<boolean> {
	try {
		const ccEmails = (event.notify_emails ?? []).slice(0, 5)
		const sent = await sendEmail(teacher, TEACHER_LIMIT, {
			to: teacher.contact_email || teacher.email,
			cc: ccEmails,
			subject: `${entries.length} nouvelles réservations — ${event.title}`,
			react: TeacherBookingDigestEmail({
				teacherFirstName: teacher.first_name,
				eventTitle: event.title,
				school: event.school,
				entries,
				planningUrl: `${env.NEXT_PUBLIC_APP_URL}/dashboard/reunions/${event.id}`,
			}),
		})
		return sent > 0
	} catch (err) {
		console.error('Envoi du digest prof échoué:', err)
		return false
	}
}
