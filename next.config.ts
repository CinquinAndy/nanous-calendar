import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
	// N'annonce pas le framework (en-tête X-Powered-By)
	poweredByHeader: false,
	async headers() {
		return [
			{
				source: '/(.*)',
				headers: [
					// Pas d'interprétation MIME hasardeuse
					{ key: 'X-Content-Type-Options', value: 'nosniff' },
					// Anti-clickjacking : le site ne s'embarque pas en iframe
					{ key: 'X-Frame-Options', value: 'DENY' },
					{ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
					// Aucune API capteur/caméra/micro utilisée
					{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
					// HTTPS imposé pendant un an. Sans includeSubDomains : la zone a un joker DNS
					// et tous les sous-domaines n'ont pas de certificat (www par exemple).
					{ key: 'Strict-Transport-Security', value: 'max-age=31536000' },
					// Politique de contenu minimale, sans effet sur Clerk : pas de <base> étranger,
					// pas de plugin, pas d'iframe. Les scripts ne sont pas encore restreints.
					{ key: 'Content-Security-Policy', value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'" },
				],
			},
		]
	},
}

export default nextConfig
