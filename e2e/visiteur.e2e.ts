import { expect, seedEvent, test } from './outils'

test('accueil : le titre animé apparaît et le bouton mène à l’inscription', async ({ page }) => {
	await page.goto('/')
	// Rendus invisibles (opacity: 0) par le serveur : seule l'animation côté navigateur les montre
	for (const part of [
		page.getByRole('heading', { level: 1 }).getByText('Nanou’s'),
		page.getByRole('link', { name: 'Je crée mes créneaux' }).locator('..'),
	]) {
		await expect(part).toHaveCSS('opacity', '1')
	}
	await page.getByRole('link', { name: 'Je crée mes créneaux' }).click()
	await expect(page).toHaveURL('/sign-up')
})

test('lien reçu par une famille : choisir un créneau mène à l’inscription, avec retour sur la réunion', async ({
	page,
}) => {
	const { slug, title } = await seedEvent()
	await page.goto(`/r/${slug}`)
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
	await expect(page.getByText('vendredi 12 juin 2099')).toBeVisible()

	await page.getByRole('button', { name: '17:00' }).click()
	await expect(page).toHaveURL(/\/sign-up\?/)
	expect(new URL(page.url()).searchParams.get('redirect_url')).toBe(`/onboarding?next=/r/${slug}`)
})

test('une réunion inconnue affiche une page introuvable, une page privée renvoie vers la connexion', async ({
	page,
}) => {
	// Le statut HTTP reste 200 : l'écran de chargement (loading.tsx) part avant la lecture en base
	await page.goto('/r/nexiste-pas')
	await expect(page.getByRole('heading', { name: '404' })).toBeVisible()
	await page.goto('/dashboard')
	await expect(page).toHaveURL(/\/sign-in\?redirect_url=/)
})
