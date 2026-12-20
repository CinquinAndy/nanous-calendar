import { NextResponse } from 'next/server'

// Calculée à chaque appel : la réponse prouve que le serveur exécute du code, pas qu'un fichier est en cache
export const dynamic = 'force-dynamic'

/**
 * Contrôle de santé du conteneur (Coolify l'appelle depuis l'intérieur : curl http://localhost:3000/api/health).
 * Volontairement sans base ni service externe : une panne de PocketBase ou de Clerk ne doit pas
 * faire tourner le conteneur en boucle. Aucun détail interne dans la réponse.
 */
export function GET() {
	return NextResponse.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
}
