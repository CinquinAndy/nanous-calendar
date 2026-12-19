import { z } from 'zod'

// Chemin relatif interne uniquement : refuse //host, /\host (les navigateurs
// traitent \ comme /) et tout caractère de contrôle → pas d'open redirect.
const nextSchema = z
	.string()
	.max(300)
	.regex(/^\/(?![/\\])[\x20-\x7E]*$/)
	.refine(v => !v.includes('\\'), 'Chemin invalide')

/**
 * Valide le paramètre `next` (retour après connexion ou onboarding).
 * Retourne le chemin s'il est interne au site, sinon undefined : l'appelant
 * retombe alors sur sa destination par défaut.
 */
export function safeNextPath(value: unknown): string | undefined {
	return nextSchema.safeParse(value).data
}
