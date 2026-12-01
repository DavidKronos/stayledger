import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { query, closeDb } from './pool.js';

async function seed(): Promise<void> {
  const email = process.env.SEED_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_PASSWORD;
  if (!email || !password || password.length < 12) throw new Error('Set SEED_EMAIL and a SEED_PASSWORD of at least 12 characters to seed a demo account.');
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const existing = await query<{ id: string }>('SELECT id FROM users WHERE email=$1', [email]);
  let userId = existing.rows[0]?.id;
  if (!userId) {
    userId = `u-${randomUUID()}`;
    await query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [userId, email, passwordHash]);
  } else await query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, userId]);
  await query('INSERT INTO settings(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
  const listingResult = await query<{ id: string }>(`INSERT INTO listings(id,user_id,name,area,example) SELECT $1,$2,'Hillside Studio','Example area',true WHERE NOT EXISTS(SELECT 1 FROM listings WHERE user_id=$2 AND name='Hillside Studio' AND deleted_at IS NULL) RETURNING id`, [`l-seed-${userId}`, userId]);
  let listingId = listingResult.rows[0]?.id;
  if (!listingId) listingId = (await query<{ id: string }>(`SELECT id FROM listings WHERE user_id=$1 AND name='Hillside Studio' AND deleted_at IS NULL LIMIT 1`, [userId])).rows[0]?.id;
  if (!listingId) throw new Error('Could not create seed listing.');
  await query(`INSERT INTO bookings(id,user_id,listing_id,platform,guest,guests,check_in,check_out,total,currency,status,ref,notes,example)
    SELECT $1,$2,$3,'airbnb','Sample guest',2,current_date+7,current_date+10,25000,'INR','confirmed','seed-ref-001','Sample booking',true
    WHERE NOT EXISTS(SELECT 1 FROM bookings WHERE user_id=$2 AND ref='seed-ref-001' AND deleted_at IS NULL)`, [`b-seed-${userId}`, userId, listingId]);
  console.log(`Seeded demo data for ${email}`);
}
seed().catch(error => { console.error(error); process.exitCode = 1; }).finally(closeDb);
