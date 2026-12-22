import { readFile } from 'node:fs/promises'
import { emailSubjectsTo, expect, seedEvent, signIn, test } from './outils'

test('réserver, recevoir la confirmation, télécharger le calendrier puis annuler', async ({ page }) => {
	const { slug, title, teacherEmail } = await seedEvent()
	const parent = await signIn(page, 'Alex', 'parent')

	await page.goto(`/r/${slug}`)
	await page.getByRole('button', { name: '17:00' }).click()
	const drawer = page.getByRole('dialog', { name: 'Confirmer le rendez-vous' })
	await expect(drawer.getByText('vendredi 12 juin 2099 · 17:00 – 17:15')).toBeVisible()
	const submit = drawer.getByRole('button', { name: 'Réserver ce créneau' })
	await expect(submit).toBeDisabled()
	await drawer.getByLabel('Prénom et nom de l’enfant').fill('Léo Martin')
	await drawer.getByLabel('Commentaire').fill('Parler de la lecture')
	await submit.click()

	await expect(page.getByRole('heading', { name: 'Rendez-vous confirmé !' })).toBeVisible()
	await expect(page.getByText('vendredi 12 juin 2099 à 17:00')).toBeVisible()
	await expect(page.getByText('n’a pas pu être envoyé')).toHaveCount(0)
	expect(await emailSubjectsTo(parent.email)).toEqual([`Rendez-vous confirmé — ${title}`])
	await expect.poll(() => emailSubjectsTo(teacherEmail)).toEqual([`Nouvelle réservation — Léo Martin (${title})`])

	const download = page.waitForEvent('download')
	await page.getByRole('link', { name: 'Apple / Outlook (.ics)' }).click()
	const ics = await readFile(await (await download).path(), 'utf8')
	expect(ics).toContain('DTSTART:20990612T150000Z')

	// Le créneau est pris pour les autres familles
	await signIn(page, 'Dominique', 'parent')
	await page.goto(`/r/${slug}`)
	await expect(page.getByRole('button', { name: '17:00' })).toBeDisabled()
})

test('annuler depuis la page de la réunion libère le créneau', async ({ page }) => {
	const { slug } = await seedEvent()
	await signIn(page, 'Alex', 'parent')
	await page.goto(`/r/${slug}`)
	await page.getByRole('button', { name: '17:00' }).click()
	await page.getByLabel('Prénom et nom de l’enfant').fill('Léo Martin')
	await page.getByRole('button', { name: 'Réserver ce créneau' }).click()
	await expect(page.getByRole('heading', { name: 'Rendez-vous confirmé !' })).toBeVisible()

	await page.goto(`/r/${slug}`)
	await expect(page.getByRole('button', { name: '17:00' })).toContainText('Votre RDV')
	await page.getByRole('button', { name: 'Annuler ce rendez-vous' }).click()
	await page.getByRole('alertdialog').getByRole('button', { name: 'Annuler le rendez-vous' }).click()

	await expect(page.getByText('La place est de nouveau disponible')).toBeVisible()
	await expect(page.getByRole('button', { name: '17:00' })).toContainText('1 place')
	await page.goto('/mes-reservations')
	await expect(page.getByText('Aucune réservation')).toBeVisible()
})
