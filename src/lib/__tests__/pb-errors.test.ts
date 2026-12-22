import { describe, expect, it } from 'bun:test'
import { ClientResponseError } from 'pocketbase'
import { isPbError } from '@/lib/pb-errors'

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
