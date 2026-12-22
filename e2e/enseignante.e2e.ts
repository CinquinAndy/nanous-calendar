import { clerkRole, expect, signIn, test, uid } from './outils'

test('première connexion, réunion, journée de créneaux et page publique', async ({ page }) => {
	// Compte Clerk tout neuf, inconnu de PocketBase : l'appli le crée puis demande le rôle
	const teacher = await signIn(page, 'Orlane')
	await page.goto('/dashboard')
	await expect(page).toHaveURL('/onboarding')
	await expect(page.getByRole('heading', { name: 'Bienvenue Orlane' })).toBeVisible()
	await page.getByRole('button', { name: 'Je suis enseignant·e' }).click()
	await expect(page).toHaveURL('/dashboard')
	expect(await clerkRole(teacher.clerkId)).toBe('teacher')

	const title = `Réunion CM2 ${uid()}`
	await page.getByRole('link', { name: 'Nouvelle réunion' }).click()
	await page.getByLabel('Titre de la réunion').fill(title)
	await page.getByLabel('École / classe').fill('École Jules Ferry')
	await page.getByRole('button', { name: 'Créer la réunion' }).click()
	await expect(page).toHaveURL(/\/dashboard\/reunions\/[a-z0-9]+$/)

	// Le 12 du mois prochain, choisi dans le calendrier français
	await page.getByRole('button', { name: 'Ajouter une journée' }).click()
	const sheet = page.getByRole('dialog', { name: 'Ajouter une journée de rendez-vous' })
	await sheet.getByLabel('Date').click()
	await page.getByRole('button', { name: /mois suivant/i }).click()
	const now = new Date()
	const day = new Intl.DateTimeFormat('fr-FR', {
		weekday: 'long',
		day: 'numeric',
		month: 'long',
		year: 'numeric',
	}).format(new Date(now.getFullYear(), now.getMonth() + 1, 12, 12))
	await page.getByRole('button', { name: day }).click()
	await sheet.getByRole('button', { name: 'Augmenter la capacité' }).click()
	await sheet.getByRole('button', { name: 'Créer 8 créneaux' }).click()
	await expect(page.getByText('8 créneaux créés.')).toBeVisible()
	await expect(page.getByText('18:45 – 19:00')).toBeVisible()
	await expect(page.getByText('0/2 réservé')).toHaveCount(8)

	// La même réunion vue par une famille, à l'adresse affichée dans l'onglet Partager
	await page.getByRole('tab', { name: 'Partager' }).click()
	const shareUrl = await page.locator('input[readonly]').first().inputValue()
	await page.context().clearCookies()
	await page.goto(shareUrl)
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
	await expect(page.getByRole('button', { name: day })).toContainText('8 créneaux libres')
	await expect(page.getByRole('button', { name: '17:00' })).toContainText('2 places')
})
