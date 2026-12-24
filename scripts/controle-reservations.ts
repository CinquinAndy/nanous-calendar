/**
 * Contrôle en lecture seule (GET uniquement) : créneaux qui ont plus de
 * réservations confirmées que de places. N'affiche que des identifiants et des nombres, aucun nom.
 * Rien n'est corrigé : c'est à la prof de choisir la famille à déplacer.
 *
 * Usage : bun scripts/controle-reservations.ts (mêmes variables que setup:pocketbase)
 * Code de sortie : 0 si tout va bien, 2 si au moins un créneau dépasse sa capacité.
 */
import PocketBase from 'pocketbase'

const { POCKETBASE_URL, POCKETBASE_SUPERUSER_TOKEN } = process.env
if (!POCKETBASE_URL || !POCKETBASE_SUPERUSER_TOKEN) {
	console.error('POCKETBASE_URL et POCKETBASE_SUPERUSER_TOKEN sont requis (cf .env.local)')
	process.exit(1)
}
const pb = new PocketBase(POCKETBASE_URL)
pb.authStore.save(POCKETBASE_SUPERUSER_TOKEN, null)

const slots = await pb.collection('slots').getFullList({ fields: 'id,event,starts_at,capacity', sort: 'starts_at' })
const bookings = await pb.collection('bookings').getFullList({ filter: 'status = "confirmed"', fields: 'slot' })

const counts = new Map<string, number>()
for (const { slot } of bookings) counts.set(slot, (counts.get(slot) ?? 0) + 1)
const overbooked = slots.filter(slot => (counts.get(slot.id) ?? 0) > slot.capacity)

for (const { id, event, starts_at, capacity } of overbooked) {
	console.log(
		`réunion ${event} · créneau ${id} · ${starts_at} · ${counts.get(id)} réservations pour ${capacity} place(s)`
	)
}
console.log(`${overbooked.length} créneau(x) au-delà de leur capacité sur ${slots.length}`)
process.exit(overbooked.length > 0 ? 2 : 0)
