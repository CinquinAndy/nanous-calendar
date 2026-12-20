import { z } from 'zod'

// Chemin relatif interne uniquement : refuse //host, /\host (les navigateurs
// traitent \ comme /) et tout caractère de contrôle → pas d'open redirect.
const nextSchema = z
	.string()
	.max(300)
	.regex(/^\/(?![/\\])[\x20-\x7E]*$/)
	.refine(v => !v.includes('\\'), 'Chemin invalide')
	// Une fois les segments « . » et « .. » résolus (« /..//hôte », « /%2e%2e//hôte »),
	// le chemin ne doit toujours pas commencer par // : rien qui ressemble à une autre adresse.
	.refine(v => !new URL(v, 'https://interne.invalid').pathname.startsWith('//'), 'Chemin invalide')

/**
 * Valide le paramètre `next` (retour après connexion ou onboarding).
 * Retourne le chemin s'il est interne au site, sinon undefined : l'appelant
 * retombe alors sur sa destination par défaut.
 */
export function safeNextPath(value: unknown): string | undefined {
	return nextSchema.safeParse(value).data
}
