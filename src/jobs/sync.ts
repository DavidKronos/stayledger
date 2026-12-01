import { query } from '../db/pool.js';
import { safeFetch } from '../domain/ssrf.js';
import { parseICalendar } from '../providers/ical.js';
import { randomUUID } from 'node:crypto';

interface ChannelLink { id: string; user_id: string; listing_id: string; platform: 'airbnb' | 'booking'; feed_url: string }
async function applyFeed(link: ChannelLink, source: string): Promise<number> {
  if (!source.includes('BEGIN:VCALENDAR')) throw new Error('Response is not a valid iCalendar feed.');
  const events = parseICalendar(source);
  const setting = await query<{ currency: string }>('SELECT currency FROM settings WHERE user_id=$1', [link.user_id]);
  const currency = setting.rows[0]?.currency ?? 'INR';
  let imported = 0;
  for (const event of events) {
    if (event.status === 'cancelled') {
      const result = await query(`UPDATE bookings SET status='cancelled',version=version+1,updated_at=now()
        WHERE user_id=$1 AND listing_id=$2 AND ical_uid=$3 AND deleted_at IS NULL AND status<>'cancelled'`, [link.user_id, link.listing_id, event.uid]);
      imported += result.rowCount ?? 0;
      continue;
    }
    if (!event.checkIn || !event.checkOut) continue;
    const result = await query(
      `INSERT INTO bookings(id,user_id,listing_id,platform,guest,guests,check_in,check_out,total,currency,status,ref,confirmation_code,ical_uid,source_platform,notes,example)
       VALUES($1,$2,$3,$4,$5,1,$6,$7,0,$8,$9,$10,$10,$11,$12,'Imported from calendar feed',false)
       ON CONFLICT (user_id,listing_id,platform,ref) WHERE ref <> '' AND deleted_at IS NULL
       DO UPDATE SET guest=EXCLUDED.guest,check_in=EXCLUDED.check_in,check_out=EXCLUDED.check_out,status=EXCLUDED.status,currency=EXCLUDED.currency,ical_uid=EXCLUDED.ical_uid,source_platform=EXCLUDED.source_platform,version=bookings.version+1,updated_at=now()
       WHERE bookings.guest IS DISTINCT FROM EXCLUDED.guest OR bookings.check_in IS DISTINCT FROM EXCLUDED.check_in OR bookings.check_out IS DISTINCT FROM EXCLUDED.check_out OR bookings.status IS DISTINCT FROM EXCLUDED.status OR bookings.currency IS DISTINCT FROM EXCLUDED.currency
       RETURNING id`,
      [`b-${randomUUID()}`, link.user_id, link.listing_id, link.platform, event.summary, event.checkIn, event.checkOut, currency, event.status, event.uid, event.uid, link.platform]
    );
    imported += result.rowCount ?? 0;
  }
  const uids = events.map(event => event.uid);
  const stale = await query(`UPDATE bookings SET status='cancelled',version=version+1,updated_at=now()
    WHERE user_id=$1 AND listing_id=$2 AND ical_uid IS NOT NULL AND NOT (ical_uid=ANY($3::text[])) AND deleted_at IS NULL AND status<>'cancelled'`, [link.user_id, link.listing_id, uids]);
  imported += stale.rowCount ?? 0;
  return imported;
}
export async function syncChannelLink(link: ChannelLink): Promise<number> {
  try {
    const response = await safeFetch(link.feed_url);
    if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}`);
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > 1_000_000) throw new Error('Calendar feed exceeds 1 MB.');
    const source = await response.text();
    if (source.length > 1_000_000) throw new Error('Calendar feed exceeds 1 MB.');
    const imported = await applyFeed(link, source);
    await query('UPDATE channel_links SET last_synced_at=now(),last_sync_error=NULL,updated_at=now() WHERE id=$1', [link.id]);
    return imported;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Feed sync failed';
    await query('UPDATE channel_links SET last_synced_at=now(),last_sync_error=$2,updated_at=now() WHERE id=$1', [link.id, message]);
    throw error;
  }
}
export async function syncAllChannelLinks(): Promise<{ links: number; imported: number; failed: number }> {
  const links = await query<ChannelLink>(`SELECT c.id,c.user_id,c.listing_id,c.platform,c.feed_url FROM channel_links c JOIN listings l ON l.id=c.listing_id AND l.user_id=c.user_id AND l.deleted_at IS NULL WHERE c.enabled=true AND c.deleted_at IS NULL ORDER BY c.last_synced_at NULLS FIRST LIMIT 100`);
  let imported = 0, failed = 0;
  for (const link of links.rows) {
    try { imported += await syncChannelLink(link); } catch { failed++; }
  }
  return { links: links.rows.length, imported, failed };
}

