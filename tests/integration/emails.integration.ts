import { beforeEach, describe, expect, it } from 'bun:test'
import { sendBookingConfirmation, sendTeacherBookingNotification } from '@/lib/email'
import { resetRateLimits } from '@/lib/rate-limit'
import type { UserRecord } from '@/types'
import { createEvent, createSlot, createUser, emailsTo } from './outils'

async function booking(parentFields: Partial<UserRecord> = {}, notify_emails: string[] = []) {
	const teacher = await createUser('teacher')
	const event = await createEvent(teacher, { notify_emails })
	const slot = await createSlot(event)
	const parent = await createUser('parent', parentFields)
	return { parent, teacher, event, slot, childName: 'Léo Martin', comment: '', bookingId: 'essai' }
}

const address = () => `cible-${crypto.randomUUID().slice(0, 8)}@example.invalid`

describe('limite d’emails par heure', () => {
	beforeEach(resetRateLimits)

	it('une même adresse, saisie par plusieurs comptes, reçoit au plus 10 confirmations d’affilée', async () => {
		const target = address()
		const first = await booking({ contact_email: target })
		// Autre compte, même adresse écrite autrement
		const second = await booking({ contact_email: target.replace('cible', 'CIBLE') })

		for (let i = 0; i < 9; i++) expect(await sendBookingConfirmation(first)).toBe(true)
		expect(await sendBookingConfirmation(second)).toBe(true)
		expect(await sendBookingConfirmation(second)).toBe(false)
		expect(await sendBookingConfirmation(first)).toBe(false)

		expect(await emailsTo(target)).toHaveLength(9)
		// Les autres familles ne sont pas touchées
		expect(await sendBookingConfirmation(await booking())).toBe(true)
	})

	it('un compte qui change d’adresse à chaque envoi est arrêté aussi', async () => {
		const base = await booking()
		const sent: boolean[] = []
		for (let i = 0; i < 12; i++) {
			sent.push(await sendBookingConfirmation({ ...base, parent: { ...base.parent, contact_email: address() } }))
		}
		expect(sent.filter(Boolean)).toHaveLength(10)
	})

	it('une adresse de suivi au-delà de sa limite est retirée, la prof reste prévenue', async () => {
		const target = address()
		const first = await booking({}, [target])
		const second = await booking({}, [target])
		for (let i = 0; i < 30; i++) expect(await sendTeacherBookingNotification(first)).toBe(true)

		expect(await sendTeacherBookingNotification(second)).toBe(true)

		const [email] = await emailsTo(second.teacher.email)
		expect(email?.cc).toBeUndefined()
		expect((await emailsTo(first.teacher.email))[0]?.cc).toEqual([target])
	})
})
