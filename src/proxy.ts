import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'

const isProtectedRoute = createRouteMatcher([
	'/dashboard(.*)',
	'/mes-reservations(.*)',
	'/profil(.*)',
	'/onboarding(.*)',
])

export default clerkMiddleware(async (auth, req) => {
	if (isProtectedRoute(req)) {
		await auth.protect()
	}
})

export const config = {
	matcher: [
		// Tout sauf les internals Next et les fichiers statiques
		'/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
		'/(api|trpc)(.*)',
		// Pages de l'appli, même quand l'adresse finit comme un nom de fichier (/r/x.html,
		// /sign-in/x.png) : sans cette ligne, la règle ci-dessus les écarte, Clerk ne tourne
		// pas et auth() lève une erreur dans la page → 500 au lieu de 404.
		'/(r|dashboard|mes-reservations|profil|onboarding|espace|sign-in|sign-up)/(.*)',
	],
}
