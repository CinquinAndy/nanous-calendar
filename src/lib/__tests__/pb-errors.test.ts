import { describe, expect, it } from 'bun:test'
import { ClientResponseError } from 'pocketbase'
import { isPbError, isUniqueViolation } from '@/lib/pb-errors'

describe('isPbError', () => {
	it('reconnaît l’erreur du SDK PocketBase par son statut', () => {
		const err = new ClientResponseError({ url: 'http://127.0.0.1/api', status: 404 })
		expect(isPbError(err, 404)).toBe(true)
		expect(isPbError(err, 400)).toBe(false)
	})

	it('ignore ce qui ne vient pas de PocketBase', () => {
		expect(isPbError(Object.assign(new Error('autre'), { status: 404 }), 404)).toBe(false)
		expect(isPbError(null, 404)).toBe(false)
		expect(isPbError('404', 404)).toBe(false)
	})
})

describe('isUniqueViolation', () => {
	const refusal = (code: string, status = 400) =>
		new ClientResponseError({ url: 'http://127.0.0.1/api', status, data: { data: { seat: { code } } } })

	it('reconnaît le champ refusé par un index unique', () => {
		expect(isUniqueViolation(refusal('validation_not_unique'), 'seat')).toBe(true)
		expect(isUniqueViolation(refusal('validation_not_unique'), 'parent')).toBe(false)
	})

	it('ignore les autres refus', () => {
		expect(isUniqueViolation(refusal('validation_required'), 'seat')).toBe(false)
		expect(isUniqueViolation(refusal('validation_not_unique', 500), 'seat')).toBe(false)
		expect(isUniqueViolation(new Error('autre'), 'seat')).toBe(false)
	})
})
