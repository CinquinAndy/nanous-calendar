import { describe, expect, it } from 'bun:test'
import { randomSuffix, slugify } from '@/lib/slug'

describe('slugify', () => {
	it('donne une adresse lisible : minuscules, sans accents ni ponctuation', () => {
		expect(slugify('Réunion CM2 — Mme Dupont')).toBe('reunion-cm2-mme-dupont')
		expect(slugify('  L’école : été & hiver !  ')).toBe('l-ecole-ete-hiver')
	})

	it('reste vide sans lettre latine ni chiffre (createEvent retombe alors sur « reunion »)', () => {
		expect(slugify('🎉 — !')).toBe('')
	})

	it('coupe à 80 caractères', () => {
		expect(slugify('a'.repeat(200))).toHaveLength(80)
	})
})

describe('randomSuffix', () => {
	it('ne contient que des caractères valables dans une adresse et varie', () => {
		const suffixes = Array.from({ length: 50 }, () => randomSuffix())
		for (const suffix of suffixes) expect(suffix).toMatch(/^[a-z0-9]{4}$/)
		expect(new Set(suffixes).size).toBeGreaterThan(40)
	})
})
