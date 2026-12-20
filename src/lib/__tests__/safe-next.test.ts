import { describe, expect, test } from 'bun:test'
import { safeNextPath } from '@/lib/safe-next'

describe('safeNextPath', () => {
	test('garde un chemin interne', () => {
		expect(safeNextPath('/r/mon-slug')).toBe('/r/mon-slug')
		expect(safeNextPath('/dashboard/reunions/abc123?onglet=creneaux')).toBe(
			'/dashboard/reunions/abc123?onglet=creneaux'
		)
		expect(safeNextPath('/')).toBe('/')
	})

	test('refuse une adresse externe', () => {
		expect(safeNextPath('https://evil.example')).toBeUndefined()
		expect(safeNextPath('http://evil.example/r/mon-slug')).toBeUndefined()
		expect(safeNextPath('//evil.example')).toBeUndefined()
		expect(safeNextPath('/\\evil.example')).toBeUndefined()
		expect(safeNextPath('/r/..\\\\evil.example')).toBeUndefined()
		expect(safeNextPath('javascript:alert(1)')).toBeUndefined()
		expect(safeNextPath('evil.example')).toBeUndefined()
		// Segments . et .. qui, une fois résolus, donnent //evil.example
		expect(safeNextPath('/..//evil.example')).toBeUndefined()
		expect(safeNextPath('/.//evil.example')).toBeUndefined()
		expect(safeNextPath('/%2e%2e//evil.example')).toBeUndefined()
		expect(safeNextPath('/r/../..//evil.example')).toBeUndefined()
	})

	test('refuse les caractères de contrôle et les valeurs trop longues', () => {
		expect(safeNextPath('/\t/evil.example')).toBeUndefined()
		expect(safeNextPath('/r/slug\n')).toBeUndefined()
		expect(safeNextPath(`/${'a'.repeat(300)}`)).toBeUndefined()
	})

	test('refuse ce qui n’est pas une chaîne', () => {
		expect(safeNextPath(undefined)).toBeUndefined()
		expect(safeNextPath(['/r/a', '/r/b'])).toBeUndefined()
		expect(safeNextPath(null)).toBeUndefined()
	})
})
