import { createHash, randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { z, ZodError } from 'zod';
import { query, transaction } from './db/pool.js';
import { ApiError, problem } from './domain/errors.js';
import { bookingPatchSchema, bookingSchema, channelLinkSchema, dateSchema, ledgerSchema, listingCreateSchema, listingSchema, loginSchema, registerSchema, settingsSchema } from './domain/schemas.js';
import { csvCell, csvRowsToObjects } from './domain/csv.js';
import { validateExternalUrl } from './domain/ssrf.js';
import { makeICalendar } from './providers/ical.js';
import { syncChannelLink } from './jobs/sync.js';

type User = { id: string; email: string };
type DbBooking = { id: string; listing_id: string; platform: 'airbnb' | 'booking'; guest: string; guests: number; check_in: string; check_out: string; total: string | number; currency: string; status: string; ref: string; notes: string; example: boolean; version?: number; created_at?: Date; updated_at?: Date };
const id = (prefix: string): string => `${prefix}-${randomUUID()}`;
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const output = new Headers(headers);
  output.set('content-type', 'application/json; charset=utf-8');
  output.set('cache-control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers: output });
}
function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  try { return schema.parse(value); }
  catch (error) {
    if (error instanceof ZodError) throw problem(422, 'Validation failed', 'Request data did not match the expected schema.', error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })));
    throw error;
  }
}
async function body(request: Request): Promise<unknown> {
  try { const text = await request.text(); if (text.length > 2_000_000) throw problem(413, 'Request too large', 'JSON request bodies must not exceed 2 MiB.'); return JSON.parse(text) as unknown; } catch (error) { if (error instanceof ApiError) throw error; throw problem(400, 'Invalid JSON', 'Request body must be valid JSON.'); }
}
function cookieToken(request: Request): string | undefined {
  const cookie = request.headers.get('cookie') ?? '';
  return cookie.split(';').map(part => part.trim()).find(part => part.startsWith('stayledger_session='))?.slice('stayledger_session='.length);
}
async function currentUser(request: Request): Promise<User | undefined> {
  const token = cookieToken(request);
  if (!token || token.length > 200) return undefined;
  const result = await query<User>(`SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [hash(token)]);
  return result.rows[0];
}
function requireUser(user: User | undefined): User {
  if (!user) throw problem(401, 'Unauthorized', 'A valid Stay Ledger session is required.');
  return user;
}
function sessionCookie(token: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === 'production' || process.env.CONTEXT === 'production' ? '; Secure' : '';
  return `stayledger_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}
async function issueSession(user: User): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'30 days\')', [hash(token), user.id]);
  return token;
}
function pathId(path: string, prefix: string): string | undefined {
  const suffix = path.slice(prefix.length);
  return suffix && !suffix.includes('/') ? decodeURIComponent(suffix) : undefined;
}
function listingShape(row: Record<string, unknown>): Record<string, unknown> {
  return { id: row.id, name: row.name, area: row.area, example: row.example, createdAt: row.created_at, updatedAt: row.updated_at };
}
function bookingShape(row: DbBooking): Record<string, unknown> {
  return { id: row.id, listingId: row.listing_id, platform: row.platform, guest: row.guest, guests: Number(row.guests), checkIn: row.check_in, checkOut: row.check_out, total: Number(row.total), currency: row.currency, status: row.status, ref: row.ref, notes: row.notes, example: row.example, version: Number(row.version ?? 1), ...(row.created_at ? { createdAt: row.created_at } : {}), ...(row.updated_at ? { updatedAt: row.updated_at } : {}) };
}
function channelLinkShape(row: Record<string, unknown>): Record<string, unknown> {
  return { id: row.id, listingId: row.listing_id, platform: row.platform, feedUrl: row.feed_url, enabled: row.enabled, lastSyncedAt: row.last_synced_at, lastSyncError: row.last_sync_error, createdAt: row.created_at, updatedAt: row.updated_at };
}
async function ensureListing(userId: string, listingId: string): Promise<void> {
  const result = await query('SELECT 1 FROM listings WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [listingId, userId]);
  if (!result.rowCount) throw problem(404, 'Listing not found', 'The requested listing does not exist.');
}
async function userCurrency(userId: string): Promise<string> {
  const result = await query<{ currency: string }>('SELECT currency FROM settings WHERE user_id=$1', [userId]);
  return result.rows[0]?.currency ?? 'INR';
}
async function register(request: Request): Promise<Response> {
  const input = parse(registerSchema, await body(request));
  const email = input.email.trim().toLowerCase();
  const user = { id: id('u'), email };
  try {
    await transaction(async client => {
      await client.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [user.id, email, await argon2.hash(input.password, { type: argon2.argon2id })]);
      await client.query('INSERT INTO settings(user_id) VALUES($1)', [user.id]);
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw problem(409, 'Account already exists', 'An account with this email already exists.');
    throw error;
  }
  const token = await issueSession(user);
  return json({ user }, 201, { 'set-cookie': sessionCookie(token, 30 * 24 * 60 * 60) });
}
async function verifyPasswordHash(storedHash: string, password: string): Promise<boolean> {
  try { return await argon2.verify(storedHash, password); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    console.error('Stored account password hash is malformed.');
    return false;
  }
}
async function login(request: Request): Promise<Response> {
  const input = parse(loginSchema, await body(request));
  const result = await query<{ id: string; email: string; password_hash: string }>('SELECT id,email,password_hash FROM users WHERE email=$1', [input.email.trim().toLowerCase()]);
  const record = result.rows[0];
  if (!record || !(await verifyPasswordHash(record.password_hash, input.password))) throw problem(401, 'Invalid credentials', 'Email or password is incorrect.');
  const user = { id: record.id, email: record.email };
  const token = await issueSession(user);
  return json({ user }, 200, { 'set-cookie': sessionCookie(token, 30 * 24 * 60 * 60) });
}
async function authRoutes(request: Request, path: string, method: string): Promise<Response | undefined> {
  if (path === '/api/auth/register' && method === 'POST') return register(request);
  if (path === '/api/auth/login' && method === 'POST') return login(request);
  if (path === '/api/auth/logout' && method === 'POST') {
    const token = cookieToken(request);
    if (token) await query('DELETE FROM sessions WHERE token_hash=$1', [hash(token)]);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }
  if ((path === '/api/auth/session' || path === '/api/auth/me') && method === 'GET') {
    const user = await currentUser(request);
    return user ? json({ user }) : json({ user: null }, 200, { 'set-cookie': sessionCookie('', 0) });
  }
  return undefined;
}
async function publicCalendar(token: string): Promise<Response> {
  if (token.length > 200) throw problem(404, 'Calendar not found', 'This calendar link is invalid or revoked.');
  const result = await query<{ listing_id: string; listing_name: string; user_id: string; platform: 'airbnb' | 'booking' }>(
    `SELECT e.listing_id,l.name AS listing_name,e.user_id,e.platform FROM ical_exports e JOIN listings l ON l.id=e.listing_id AND l.deleted_at IS NULL WHERE e.token_hash=$1 AND e.revoked_at IS NULL`, [hash(token)]
  );
  const exportRecord = result.rows[0];
  if (!exportRecord) throw problem(404, 'Calendar not found', 'This calendar link is invalid or revoked.');
  const bookings = await query<DbBooking>(`SELECT id,listing_id,platform,guest,guests,check_in::text,check_out::text,total,currency,status,ref,notes,example FROM bookings WHERE user_id=$1 AND listing_id=$2 AND source_platform IS DISTINCT FROM $3 AND deleted_at IS NULL AND status<>'cancelled' ORDER BY check_in`, [exportRecord.user_id, exportRecord.listing_id, exportRecord.platform]);
  return new Response(makeICalendar(bookings.rows.map(row => ({ id: row.id, checkIn: row.check_in, checkOut: row.check_out, status: row.status })), `Stay Ledger - ${exportRecord.listing_name}`), { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}
async function createBooking(user: User, raw: unknown): Promise<Record<string, unknown>> {
  const input = parse(bookingSchema, raw);
  const currency = raw && typeof raw === 'object' && Object.prototype.hasOwnProperty.call(raw, 'currency') ? input.currency : await userCurrency(user.id);
  await ensureListing(user.id, input.listingId);
  const result = await query<DbBooking>(
    `INSERT INTO bookings(id,user_id,listing_id,platform,guest,guests,check_in,check_out,total,currency,status,ref,notes,example)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING id,listing_id,platform,guest,guests,check_in::text,check_out::text,total,currency,status,ref,notes,example,version,created_at,updated_at`,
    [input.id ?? id('b'), user.id, input.listingId, input.platform, input.guest, input.guests, input.checkIn, input.checkOut, input.total, currency.toUpperCase(), input.status, input.ref, input.notes, input.example]
  );
  return bookingShape(result.rows[0]!);
}
async function patchBooking(user: User, bookingId: string, raw: unknown, ifMatch: string | null): Promise<Record<string, unknown>> {
  const current = await query<DbBooking>(`SELECT id,listing_id,platform,guest,guests,check_in::text,check_out::text,total,currency,status,ref,notes,example,version FROM bookings WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [bookingId, user.id]);
  if (!current.rows[0]) throw problem(404, 'Booking not found', 'The requested booking does not exist.');
  const old = current.rows[0];
  if (ifMatch) {
    const supplied = ifMatch.trim().replace(/^W\/"?/, '').replace(/"$/, '');
    if (supplied !== String(old.version ?? 1)) throw problem(412, 'Booking changed elsewhere', 'This booking changed elsewhere. Reload');
  }
  const patch = parse(bookingPatchSchema, raw);
  const input = parse(bookingSchema, { listingId: old.listing_id, platform: old.platform, guest: old.guest, guests: old.guests, checkIn: old.check_in, checkOut: old.check_out, total: Number(old.total), currency: old.currency, status: old.status, ref: old.ref, notes: old.notes, example: old.example, ...patch });
  await ensureListing(user.id, input.listingId);
  const result = await query<DbBooking>(
    `UPDATE bookings SET listing_id=$1,platform=$2,guest=$3,guests=$4,check_in=$5,check_out=$6,total=$7,currency=$8,status=$9,ref=$10,notes=$11,example=$12,version=version+1,updated_at=now()
     WHERE id=$13 AND user_id=$14 AND deleted_at IS NULL
     RETURNING id,listing_id,platform,guest,guests,check_in::text,check_out::text,total,currency,status,ref,notes,example,version,created_at,updated_at`,
    [input.listingId, input.platform, input.guest, input.guests, input.checkIn, input.checkOut, input.total, input.currency.toUpperCase(), input.status, input.ref, input.notes, input.example, bookingId, user.id]
  );
  return bookingShape(result.rows[0]!);
}
async function listBookings(user: User, url: URL): Promise<Response> {
  const values: unknown[] = [user.id];
  const filters = ['b.user_id=$1', 'b.deleted_at IS NULL', 'l.deleted_at IS NULL'];
  const add = (sql: string, value: unknown) => { values.push(value); filters.push(sql.replace('?', `$${values.length}`)); };
  const q = url.searchParams.get('q')?.trim();
  if (q) { values.push(q); const p = `$${values.length}`; filters.push(`(b.guest ILIKE '%' || ${p} || '%' OR b.ref ILIKE '%' || ${p} || '%' OR b.notes ILIKE '%' || ${p} || '%' OR l.name ILIKE '%' || ${p} || '%')`); }
  if (url.searchParams.has('platform') && url.searchParams.get('platform') !== 'all') add('b.platform=?', url.searchParams.get('platform'));
  if (url.searchParams.has('listingId') && url.searchParams.get('listingId') !== 'all') add('b.listing_id=?', url.searchParams.get('listingId'));
  if (url.searchParams.get('status') === 'active') filters.push(`b.status <> 'cancelled'`);
  else if (url.searchParams.has('status') && url.searchParams.get('status') !== 'all') add('b.status=?', url.searchParams.get('status'));
  if (url.searchParams.get('when') === 'upcoming') filters.push('b.check_out >= current_date');
  else if (url.searchParams.get('when') === 'past') filters.push('b.check_out < current_date');
  if (url.searchParams.has('from')) add('b.check_out>=?', parse(dateSchema, url.searchParams.get('from')));
  if (url.searchParams.has('to')) add('b.check_in<=?', parse(dateSchema, url.searchParams.get('to')));
  const limit = Math.trunc(Math.max(1, Math.min(500, Number(url.searchParams.get('limit') ?? 200) || 200)));
  const result = await query<DbBooking>(`SELECT b.id,b.listing_id,b.platform,b.guest,b.guests,b.check_in::text,b.check_out::text,b.total,b.currency,b.status,b.ref,b.notes,b.example,b.version,b.created_at,b.updated_at
    FROM bookings b JOIN listings l ON l.id=b.listing_id WHERE ${filters.join(' AND ')} ORDER BY b.check_in,b.created_at LIMIT ${limit}`, values);
  return json({ bookings: result.rows.map(bookingShape) });
}
async function handleListings(user: User, request: Request, path: string, method: string): Promise<Response | undefined> {
  if (path === '/api/listings' && method === 'GET') {
    const result = await query(`SELECT id,name,area,example,created_at,updated_at FROM listings WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`, [user.id]);
    return json({ listings: result.rows.map(listingShape) });
  }
  if (path === '/api/listings' && method === 'POST') {
    const input = parse(listingCreateSchema, await body(request));
    const result = await query(`INSERT INTO listings(id,user_id,name,area,example) VALUES($1,$2,$3,$4,$5) RETURNING id,name,area,example,created_at,updated_at`, [input.id ?? id('l'), user.id, input.name, input.area, input.example]);
    return json({ listing: listingShape(result.rows[0]!) }, 201);
  }
  const listingId = pathId(path, '/api/listings/');
  if (!listingId) return undefined;
  if (method === 'PATCH') {
    const current = await query(`SELECT id,name,area,example FROM listings WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [listingId, user.id]);
    if (!current.rows[0]) throw problem(404, 'Listing not found', 'The requested listing does not exist.');
    const patch = parse(listingSchema.partial().strict(), await body(request));
    const merged = parse(listingSchema, { ...current.rows[0], ...patch });
    const result = await query(`UPDATE listings SET name=$1,area=$2,example=$3,updated_at=now() WHERE id=$4 AND user_id=$5 RETURNING id,name,area,example,created_at,updated_at`, [merged.name, merged.area, merged.example, listingId, user.id]);
    return json({ listing: listingShape(result.rows[0]!) });
  }
  if (method === 'DELETE') {
    const hasBookings = await query(`SELECT 1 FROM bookings WHERE listing_id=$1 AND user_id=$2 AND deleted_at IS NULL LIMIT 1`, [listingId, user.id]);
    if (hasBookings.rowCount) throw problem(409, 'Listing has bookings', 'Remove or archive this listing’s bookings before deleting it.');
    const hasChannels = await query(`SELECT 1 FROM channel_links WHERE listing_id=$1 AND user_id=$2 AND deleted_at IS NULL LIMIT 1`, [listingId, user.id]);
    if (hasChannels.rowCount) throw problem(409, 'Listing has channel links', 'Remove or disable this listing’s channel links before deleting it.');
    const result = await query(`UPDATE listings SET deleted_at=now(),updated_at=now() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id`, [listingId, user.id]);
    if (!result.rowCount) throw problem(404, 'Listing not found', 'The requested listing does not exist.');
    return json({ ok: true });
  }
  return undefined;
}
async function handleChannelLinks(user: User, request: Request, path: string, method: string): Promise<Response | undefined> {
  if (path === '/api/channel-links' && method === 'GET') {
    const result = await query(`SELECT id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at FROM channel_links WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at`, [user.id]);
    return json({ channelLinks: result.rows.map((row: Record<string, unknown>) => ({ id: row.id, listingId: row.listing_id, platform: row.platform, feedUrl: row.feed_url, enabled: row.enabled, lastSyncedAt: row.last_synced_at, lastSyncError: row.last_sync_error, createdAt: row.created_at, updatedAt: row.updated_at })) });
  }
  if (path === '/api/channel-links' && method === 'POST') {
    const input = parse(channelLinkSchema, await body(request));
    await ensureListing(user.id, input.listingId);
    const url = await validateExternalUrl(input.feedUrl);
    const result = await query(`INSERT INTO channel_links(id,user_id,listing_id,platform,feed_url,enabled) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at`, [id('c'), user.id, input.listingId, input.platform, url.toString(), input.enabled]);
    return json({ channelLink: channelLinkShape(result.rows[0] as Record<string, unknown>) }, 201);
  }
  const channelId = pathId(path, '/api/channel-links/');
  if (!channelId) return undefined;
  if (method === 'PATCH') {
    const current = await query<{ id: string; listing_id: string; platform: 'airbnb' | 'booking'; feed_url: string; enabled: boolean }>(`SELECT id,listing_id,platform,feed_url,enabled FROM channel_links WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [channelId, user.id]);
    const old = current.rows[0];
    if (!old) throw problem(404, 'Channel link not found', 'The requested channel link does not exist.');
    const patch = parse(channelLinkSchema.partial().strict(), await body(request));
    const input = parse(channelLinkSchema, { listingId: old.listing_id, platform: old.platform, feedUrl: old.feed_url, enabled: old.enabled, ...patch });
    await ensureListing(user.id, input.listingId);
    const url = await validateExternalUrl(input.feedUrl);
    const result = await query(`UPDATE channel_links SET listing_id=$1,platform=$2,feed_url=$3,enabled=$4,updated_at=now() WHERE id=$5 AND user_id=$6 RETURNING id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at`, [input.listingId, input.platform, url.toString(), input.enabled, channelId, user.id]);
    return json({ channelLink: channelLinkShape(result.rows[0] as Record<string, unknown>) });
  }
  if (method === 'DELETE') {
    const result = await query(`UPDATE channel_links SET deleted_at=now(),enabled=false,updated_at=now() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id`, [channelId, user.id]);
    if (!result.rowCount) throw problem(404, 'Channel link not found', 'The requested channel link does not exist.');
    return json({ ok: true });
  }
  return undefined;
}
async function handleBookings(user: User, request: Request, path: string, method: string, url: URL): Promise<Response | undefined> {
  if (path === '/api/bookings' && method === 'GET') return listBookings(user, url);
  if (path === '/api/bookings' && method === 'POST') return json({ booking: await createBooking(user, await body(request)) }, 201);
  const cancelMatch = /^\/api\/bookings\/([^/]+)\/cancel$/.exec(path);
  if (cancelMatch && method === 'POST') {
    const bookingId = decodeURIComponent(cancelMatch[1]!);
    const result = await query<DbBooking>(`UPDATE bookings SET status='cancelled',version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id,listing_id,platform,guest,guests,check_in::text,check_out::text,total,currency,status,ref,notes,example,version,created_at,updated_at`, [bookingId, user.id]);
    if (!result.rowCount) throw problem(404, 'Booking not found', 'The requested booking does not exist.');
    return json({ booking: bookingShape(result.rows[0]!) });
  }
  const bookingId = pathId(path, '/api/bookings/');
  if (!bookingId) return undefined;
  if (method === 'PATCH') return json({ booking: await patchBooking(user, bookingId, await body(request), request.headers.get('if-match')) });
  if (method === 'DELETE') {
    const result = await query(`UPDATE bookings SET deleted_at=now(),updated_at=now() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id`, [bookingId, user.id]);
    if (!result.rowCount) throw problem(404, 'Booking not found', 'The requested booking does not exist.');
    return json({ ok: true });
  }
  return undefined;
}
async function handleConflicts(user: User): Promise<Response> {
  const result = await query(`SELECT a.id AS booking_id,b.id AS conflicting_booking_id,a.listing_id,a.check_in::text,a.check_out::text,b.check_in::text AS conflict_check_in,b.check_out::text AS conflict_check_out
    FROM bookings a JOIN bookings b ON a.listing_id=b.listing_id AND a.id<b.id AND a.check_in<b.check_out AND a.check_out>b.check_in
    JOIN listings l ON l.id=a.listing_id AND l.deleted_at IS NULL
    WHERE a.user_id=$1 AND b.user_id=$1 AND a.deleted_at IS NULL AND b.deleted_at IS NULL AND a.status<>'cancelled' AND b.status<>'cancelled'
    ORDER BY a.check_in LIMIT 500`, [user.id]);
  return json({ conflicts: result.rows.map(row => ({ bookingId: row.booking_id, conflictingBookingId: row.conflicting_booking_id, listingId: row.listing_id, checkIn: row.check_in, checkOut: row.check_out, conflictCheckIn: row.conflict_check_in, conflictCheckOut: row.conflict_check_out })) });
}
async function handleLedger(user: User, request: Request, method: string, url: URL): Promise<Response | undefined> {
  if (url.pathname !== '/api/ledger' && !/^\/api\/ledger\/[^/]+\/reverse$/.test(url.pathname)) return undefined;
  if (method === 'GET') {
    const values: unknown[] = [user.id], filters = ['user_id=$1'];
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (from) { const parsed = parse(dateSchema, from); values.push(parsed); filters.push(`occurred_on >= $${values.length}`); }
    if (to) { const parsed = parse(dateSchema, to); values.push(parsed); filters.push(`occurred_on <= $${values.length}`); }
    const result = await query(`SELECT id,booking_id,type,description,amount,currency,occurred_on::text,created_at FROM ledger_entries WHERE ${filters.join(' AND ')} ORDER BY occurred_on DESC,created_at DESC LIMIT 1000`, values);
    return json({ entries: result.rows.map((row: Record<string, unknown>) => ({ id: row.id, bookingId: row.booking_id, type: row.type, description: row.description, amount: Number(row.amount), currency: row.currency, occurredOn: row.occurred_on, createdAt: row.created_at })) });
  }
  if (method === 'POST' && /^\/api\/ledger\/[^/]+\/reverse$/.test(url.pathname)) {
    const entryId = url.pathname.split('/')[3]!;
    const payload = parse(z.object({ memo: z.string().trim().min(1).max(1000) }).strict(), await body(request));
    const original = await query<{ id: string; booking_id: string | null; listing_id: string | null; type: string; amount: string; currency: string; occurred_on: string }>('SELECT id,booking_id,listing_id,type,amount,currency,occurred_on::text FROM ledger_entries WHERE id=$1 AND user_id=$2', [entryId, user.id]);
    if (!original.rows[0]) throw problem(404, 'Ledger entry not found', 'The ledger entry does not exist.');
    const source = original.rows[0];
    const result = await query(`INSERT INTO ledger_entries(id,user_id,booking_id,listing_id,type,description,amount,currency,occurred_on,reverses_entry_id,memo,entry_date,accrual_date,source)
      VALUES($1,$2,$3,$4,'adjustment',$5,$6,$7,$8,$9,$10,$11,$12,'manual')
      RETURNING id,booking_id,listing_id,type,description,amount,currency,occurred_on::text,reverses_entry_id,memo,created_at`, [id('e'), user.id, source.booking_id, source.listing_id, `Reversal of ${source.id}`, -Number(source.amount), source.currency, source.occurred_on, source.id, payload.memo, source.occurred_on, source.occurred_on]);
    const row = result.rows[0]! as Record<string, unknown>;
    return json({ entry: { id: row.id, bookingId: row.booking_id, listingId: row.listing_id, type: row.type, description: row.description, amount: Number(row.amount), currency: row.currency, occurredOn: row.occurred_on, reversesEntryId: row.reverses_entry_id, memo: row.memo, createdAt: row.created_at } }, 201);
  }
  if (method === 'POST') {
    const raw = await body(request);
    const input = parse(ledgerSchema, raw);
    const currency = raw && typeof raw === 'object' && Object.prototype.hasOwnProperty.call(raw, 'currency') ? input.currency : await userCurrency(user.id);
    if (input.bookingId) {
      const owned = await query('SELECT 1 FROM bookings WHERE id=$1 AND user_id=$2', [input.bookingId, user.id]);
      if (!owned.rowCount) throw problem(404, 'Booking not found', 'The linked booking does not exist.');
    }
    const result = await query(`INSERT INTO ledger_entries(id,user_id,booking_id,type,description,amount,currency,occurred_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,booking_id,type,description,amount,currency,occurred_on::text,created_at`, [id('e'), user.id, input.bookingId ?? null, input.type, input.description, input.amount, currency.toUpperCase(), input.occurredOn]);
    const row = result.rows[0]!;
    return json({ entry: { id: row.id, bookingId: row.booking_id, type: row.type, description: row.description, amount: Number(row.amount), currency: row.currency, occurredOn: row.occurred_on, createdAt: row.created_at } }, 201);
  }
  return undefined;
}
async function handleAnalytics(user: User): Promise<Response> {
  const [summary, payouts, channels, monthly, listings] = await Promise.all([
    query(`SELECT count(*) FILTER(WHERE status<>'cancelled') AS bookings,count(*) FILTER(WHERE check_in<=current_date AND check_out>current_date AND status<>'cancelled') AS stays_now FROM bookings WHERE user_id=$1 AND deleted_at IS NULL`, [user.id]),
    query(`SELECT currency,coalesce(sum(total),0) AS payout FROM bookings WHERE user_id=$1 AND deleted_at IS NULL AND status<>'cancelled' GROUP BY currency ORDER BY currency`, [user.id]),
    query(`SELECT platform,currency,count(*) AS bookings,coalesce(sum(total),0) AS payout FROM bookings WHERE user_id=$1 AND deleted_at IS NULL AND status<>'cancelled' GROUP BY platform,currency ORDER BY platform,currency`, [user.id]),
    query(`SELECT to_char(date_trunc('month',check_in),'YYYY-MM') AS month,currency,count(*) AS bookings,coalesce(sum(total),0) AS payout FROM bookings WHERE user_id=$1 AND deleted_at IS NULL AND status<>'cancelled' GROUP BY 1,currency ORDER BY 1 DESC,currency LIMIT 48`, [user.id]),
    query(`SELECT l.id,l.name,b.currency,count(b.id) AS bookings,coalesce(sum(b.total),0) AS payout FROM listings l LEFT JOIN bookings b ON b.listing_id=l.id AND b.user_id=l.user_id AND b.deleted_at IS NULL AND b.status<>'cancelled' WHERE l.user_id=$1 AND l.deleted_at IS NULL GROUP BY l.id,l.name,b.currency ORDER BY l.name,b.currency`, [user.id])
  ]);
  const s = summary.rows[0]!;
  const payoutByCurrency = payouts.rows.map((row: Record<string, unknown>) => ({ currency: row.currency, payout: Number(row.payout) }));
  return json({
    summary: { bookings: Number(s.bookings), staysNow: Number(s.stays_now), payout: payoutByCurrency.length === 1 ? payoutByCurrency[0]!.payout : payoutByCurrency.length === 0 ? 0 : null, payoutByCurrency },
    channels: channels.rows.map((row: Record<string, unknown>) => ({ platform: row.platform, currency: row.currency, bookings: Number(row.bookings), payout: Number(row.payout) })),
    monthly: monthly.rows.map((row: Record<string, unknown>) => ({ month: row.month, currency: row.currency, bookings: Number(row.bookings), payout: Number(row.payout) })),
    listings: listings.rows.map((row: Record<string, unknown>) => ({ id: row.id, name: row.name, currency: row.currency, bookings: Number(row.bookings), payout: Number(row.payout) }))
  });
}
async function handleTax(user: User, url: URL): Promise<Response> {
  const requestedYear = url.searchParams.get('year') ?? String(new Date().getUTCFullYear());
  if (!/^\d{4}$/.test(requestedYear) || Number(requestedYear) < 1900 || Number(requestedYear) > 2100) throw problem(400, 'Invalid year', 'year must be a four-digit calendar year between 1900 and 2100.');
  const settings = await query<{ tax_rate: string }>('SELECT tax_rate FROM settings WHERE user_id=$1', [user.id]);
  const rate = Number(settings.rows[0]?.tax_rate ?? 0);
  const ledger = await query<{ type: string; currency: string; amount: string }>(`SELECT type,currency,sum(amount) AS amount FROM ledger_entries WHERE user_id=$1 AND occurred_on >= $2::date AND occurred_on < ($2::date + interval '1 year') GROUP BY type,currency`, [user.id, `${requestedYear}-01-01`]);
  const bookings = await query<{ currency: string; amount: string }>(`SELECT currency,sum(total) AS amount FROM bookings WHERE user_id=$1 AND deleted_at IS NULL AND status<>'cancelled' AND check_in >= $2::date AND check_in < ($2::date + interval '1 year') GROUP BY currency`, [user.id, `${requestedYear}-01-01`]);
  const totals = new Map<string, { income: number; expense: number; taxPaid: number }>();
  for (const row of ledger.rows) {
    const current = totals.get(row.currency) ?? { income: 0, expense: 0, taxPaid: 0 };
    if (row.type === 'income') current.income += Number(row.amount);
    if (row.type === 'expense') current.expense += Number(row.amount);
    if (row.type === 'tax') current.taxPaid += Number(row.amount);
    totals.set(row.currency, current);
  }
  const incomeCurrencies = new Set(ledger.rows.filter(row => row.type === 'income').map(row => row.currency));
  for (const row of bookings.rows) {
    if (incomeCurrencies.has(row.currency)) continue;
    const current = totals.get(row.currency) ?? { income: 0, expense: 0, taxPaid: 0 };
    current.income += Number(row.amount);
    totals.set(row.currency, current);
  }
  return json({ year: Number(requestedYear), taxRate: rate, currencies: [...totals.entries()].map(([currency, value]) => ({ currency, income: value.income, expenses: value.expense, taxableIncome: Math.max(0, value.income - value.expense), taxPaid: value.taxPaid, estimatedTax: Math.max(0, value.income - value.expense) * rate / 100 })) });
}
async function handleAudit(user: User, url: URL): Promise<Response> {
  const limit = Math.trunc(Math.max(1, Math.min(500, Number(url.searchParams.get('limit') ?? 100) || 100)));
  const result = await query(`SELECT id,action,entity,entity_id,before_data,after_data,created_at,previous_hash,hash FROM audit_log WHERE user_id=$1 ORDER BY id DESC LIMIT ${limit}`, [user.id]);
  return json({ events: result.rows.map((row: Record<string, unknown>) => ({ id: row.id, action: row.action, entity: row.entity, entityId: row.entity_id, before: row.before_data, after: row.after_data, createdAt: row.created_at, previousHash: row.previous_hash, hash: row.hash })) });
}
function importField(row: Record<string, string>, ...names: string[]): string {
  const normalized = new Map(Object.entries(row).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ''), value]));
  for (const name of names) { const value = normalized.get(name.toLowerCase().replace(/[^a-z0-9]/g, '')); if (value !== undefined) return value.trim(); }
  return '';
}
async function handleImports(user: User, request: Request): Promise<Response> {
  const contentType = request.headers.get('content-type') ?? '';
  let records: Record<string, string>[];
  if (contentType.includes('text/csv')) {
    try { records = csvRowsToObjects(await request.text()); } catch (error) { throw problem(400, 'Invalid CSV', error instanceof Error ? error.message : 'CSV could not be parsed.'); }
  } else {
    const payload = await body(request) as { rows?: unknown };
    if (!Array.isArray(payload?.rows) || payload.rows.length > 5000) throw problem(400, 'Invalid import', 'Provide a rows array containing no more than 5000 bookings.');
    records = payload.rows.filter((row): row is Record<string, string> => typeof row === 'object' && row !== null).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value ?? '')])));
  }
  const listings = await query<{ id: string; name: string }>('SELECT id,name FROM listings WHERE user_id=$1 AND deleted_at IS NULL', [user.id]);
  const byId = new Map(listings.rows.map(row => [row.id, row.id]));
  const byName = new Map(listings.rows.map(row => [row.name.toLowerCase(), row.id]));  const defaultCurrency = await userCurrency(user.id);

  const valid: Array<z.infer<typeof bookingSchema>> = [], errors: Array<{ row: number; message: string }> = [];
  for (const [index, row] of records.entries()) {
    const listingRaw = importField(row, 'listingId', 'Listing');
    const listingId = byId.get(listingRaw) ?? byName.get(listingRaw.toLowerCase()) ?? listingRaw;
    const channel = importField(row, 'platform', 'Channel').toLowerCase();
    const status = importField(row, 'status', 'Status').toLowerCase();
    const raw = { listingId, platform: channel.includes('booking') ? 'booking' : channel.includes('airbnb') ? 'airbnb' : channel, guest: importField(row, 'guest', 'Guest'), guests: importField(row, 'guests', 'Guests') || 1, checkIn: importField(row, 'checkIn', 'Check-in'), checkOut: importField(row, 'checkOut', 'Check-out'), total: importField(row, 'total', 'Payout'), currency: importField(row, 'currency', 'Currency') || defaultCurrency, status: status || 'confirmed', ref: importField(row, 'ref', 'Confirmation code'), notes: importField(row, 'notes', 'Notes'), example: false };
    try { const parsed = parse(bookingSchema, raw); if (!byId.has(parsed.listingId)) throw new Error('Listing does not belong to this account.'); valid.push(parsed); }
    catch (error) { errors.push({ row: index + 2, message: error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Invalid booking.' }); }
  }
  const resultIds = await transaction(async client => {
    const inserted: string[] = [];
    for (const [index, item] of valid.entries()) {
      const bookingId = id('b');
      const result = await client.query(`INSERT INTO bookings(id,user_id,listing_id,platform,guest,guests,check_in,check_out,total,currency,status,ref,confirmation_code,notes,example)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,false)
        ON CONFLICT (user_id,listing_id,platform,ref) WHERE ref <> '' AND deleted_at IS NULL DO NOTHING
        RETURNING id`, [bookingId, user.id, item.listingId, item.platform, item.guest, item.guests, item.checkIn, item.checkOut, item.total, item.currency.toUpperCase(), item.status, item.ref, item.notes]);
      if (result.rowCount) inserted.push(result.rows[0].id);
      else errors.push({ row: index + 2, message: 'Duplicate confirmation code or existing booking.' });
    }
    return inserted;
  });
  return json({ imported: resultIds.length, errors }, resultIds.length ? 201 : 200);
}
async function handleExport(user: User): Promise<Response> {
  const result = await query<DbBooking & { listing_name: string }>(`SELECT b.id,b.listing_id,l.name AS listing_name,b.platform,b.guest,b.guests,b.check_in::text,b.check_out::text,b.total,b.currency,b.status,b.ref,b.notes,b.example
    FROM bookings b JOIN listings l ON l.id=b.listing_id WHERE b.user_id=$1 AND b.deleted_at IS NULL AND l.deleted_at IS NULL ORDER BY b.check_in,b.created_at`, [user.id]);
  const header = ['Channel', 'Listing', 'Guest', 'Guests', 'Check-in', 'Check-out', 'Nights', 'Payout', 'Currency', 'Status', 'Confirmation code', 'Notes'];
  const statusLabels: Record<string, string> = { confirmed: 'Confirmed', pending: 'Pending', cancelled: 'Cancelled' };
  const lines = [header, ...result.rows.map(row => [row.platform === 'booking' ? 'Booking.com' : 'Airbnb', row.listing_name, row.guest, row.guests, row.check_in, row.check_out, Math.round((Date.parse(`${row.check_out}T00:00:00Z`) - Date.parse(`${row.check_in}T00:00:00Z`)) / 86400000), Number(row.total).toFixed(2), row.currency, statusLabels[row.status] ?? row.status, row.ref, row.notes])].map(line => line.map(csvCell).join(','));
  return new Response(`\uFEFF${lines.join('\r\n')}`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="stay-ledger-export.csv"', 'cache-control': 'no-store' } });
}
async function handleSettings(user: User, request: Request, method: string): Promise<Response | undefined> {

  if (method === 'GET') {
    await query('INSERT INTO settings(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [user.id]);
    const result = await query('SELECT currency,timezone,tax_rate,updated_at FROM settings WHERE user_id=$1', [user.id]);
    const row = result.rows[0]!;
    return json({ settings: { currency: row.currency, timezone: row.timezone, taxRate: Number(row.tax_rate), updatedAt: row.updated_at } });
  }
  if (method === 'PATCH' || method === 'PUT') {
    const patch = parse(settingsSchema, await body(request));
    await query(`INSERT INTO settings(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING`, [user.id]);
    const current = await query<{ currency: string; timezone: string; tax_rate: string }>('SELECT currency,timezone,tax_rate FROM settings WHERE user_id=$1', [user.id]);
    const merged = { currency: patch.currency?.toUpperCase() ?? current.rows[0]!.currency, timezone: patch.timezone ?? current.rows[0]!.timezone, taxRate: patch.taxRate ?? Number(current.rows[0]!.tax_rate) };
    const result = await query('UPDATE settings SET currency=$1,timezone=$2,tax_rate=$3,updated_at=now() WHERE user_id=$4 RETURNING currency,timezone,tax_rate,updated_at', [merged.currency, merged.timezone, merged.taxRate, user.id]);
    const row = result.rows[0]!;
    return json({ settings: { currency: row.currency, timezone: row.timezone, taxRate: Number(row.tax_rate), updatedAt: row.updated_at } });
  }
  return undefined;
}
async function handleCalendarExports(user: User, request: Request, path: string, method: string): Promise<Response | undefined> {
  if (path === '/api/ical/exports' && method === 'POST') {
    const payload = z.object({ listingId: z.string().min(1).max(120), platform: z.enum(['airbnb', 'booking']).default('booking') }).strict();
    const input = parse(payload, await body(request));
    await ensureListing(user.id, input.listingId);
    const token = randomBytes(32).toString('base64url');
    const exportId = id('ical');
    await query('INSERT INTO ical_exports(id,user_id,listing_id,platform,token_hash) VALUES($1,$2,$3,$4,$5)', [exportId, user.id, input.listingId, input.platform, hash(token)]);
    return json({ export: { id: exportId, listingId: input.listingId, url: `/api/ical/${token}`, token } }, 201);
  }
  if (path === '/api/ical/exports' && method === 'GET') {
    const result = await query(`SELECT e.id,e.listing_id,l.name,e.created_at,e.revoked_at FROM ical_exports e JOIN listings l ON l.id=e.listing_id WHERE e.user_id=$1 ORDER BY e.created_at DESC`, [user.id]);
    return json({ exports: result.rows.map((row: Record<string, unknown>) => ({ id: row.id, listingId: row.listing_id, listingName: row.name, createdAt: row.created_at, revokedAt: row.revoked_at })) });
  }
  const exportId = pathId(path, '/api/ical/exports/');
  if (exportId && method === 'DELETE') {
    const result = await query(`UPDATE ical_exports SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`, [exportId, user.id]);
    if (!result.rowCount) throw problem(404, 'Calendar export not found', 'The export does not exist or is already revoked.');
    return json({ ok: true });
  }
  return undefined;
}
async function handleCalendarImport(user: User, request: Request): Promise<Response> {
  const input = parse(channelLinkSchema, await body(request));
  await ensureListing(user.id, input.listingId);
  const url = await validateExternalUrl(input.feedUrl);
  const created = await query<{ id: string; user_id: string; listing_id: string; platform: 'airbnb' | 'booking'; feed_url: string }>(
    `INSERT INTO channel_links(id,user_id,listing_id,platform,feed_url,enabled) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,user_id,listing_id,platform,feed_url`,
    [id('c'), user.id, input.listingId, input.platform, url.toString(), input.enabled]
  );
  try { const imported = await syncChannelLink(created.rows[0]!); return json({ imported, channelLinkId: created.rows[0]!.id }, 201); }
  catch (error) { throw problem(502, 'Calendar import failed', error instanceof Error ? error.message : 'The calendar feed could not be imported.'); }
}
async function handleSync(user: User): Promise<Response> {
  const links = await query<{ id: string; user_id: string; listing_id: string; platform: 'airbnb' | 'booking'; feed_url: string }>(`SELECT id,user_id,listing_id,platform,feed_url FROM channel_links WHERE user_id=$1 AND enabled=true AND deleted_at IS NULL ORDER BY last_synced_at NULLS FIRST LIMIT 50`, [user.id]);
  let imported = 0, failed = 0;
  for (const link of links.rows) { try { imported += await syncChannelLink(link); } catch { failed++; } }
  return json({ links: links.rows.length, imported, failed });
}
async function handleHealth(): Promise<Response> {
  try { await query('SELECT 1'); return json({ status: 'ok', database: 'ok', timestamp: new Date().toISOString() }); }
  catch { return json({ status: 'degraded', database: 'unavailable', timestamp: new Date().toISOString() }, 503); }
}
export async function handleApi(request: Request): Promise<Response> {
  const candidateRequestId = request.headers.get('x-request-id') ?? '';
  const requestId = /^[a-zA-Z0-9._-]{1,128}$/.test(candidateRequestId) ? candidateRequestId : randomUUID();
  const rawPath = new URL(request.url).pathname;
  let path = rawPath.replace(/^\/\.netlify\/functions\/api(?=\/|$)/, '/api');
  path = path.replace(/^\/api\/v1(?=\/|$)/, '/api');
  if (!path.startsWith('/api/')) path = `/api${path === '/' ? '' : path}`;
  const method = request.method.toUpperCase();
  const routeUrl = new URL(request.url);
  routeUrl.pathname = path;
  try {
    if (path === '/api/health' && method === 'GET') return await handleHealth();
    const authResult = await authRoutes(request, path, method);
    if (authResult) return authResult;
    const segments = path.split('/').filter(Boolean);
    if (method === 'GET' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'ical' && !['exports', 'imports'].includes(segments[2]!)) return await publicCalendar(segments[2]!);
    const user = requireUser(await currentUser(request));
    let result: Response | undefined;
    result = await handleListings(user, request, path, method); if (result) return result;
    result = await handleChannelLinks(user, request, path, method); if (result) return result;
    result = await handleBookings(user, request, path, method, routeUrl); if (result) return result;
    if (path === '/api/conflicts' && method === 'GET') return await handleConflicts(user);
    if (path.startsWith('/api/conflicts/') && path.endsWith('/resolve') && method === 'POST') {
      const conflictId = pathId(path, '/api/conflicts/')?.replace(/\/resolve$/, '');
      if (!conflictId) throw problem(404, 'Conflict not found', 'The conflict could not be found.');
      const payload = parse(z.object({ note: z.string().trim().min(1).max(1000) }).strict(), await body(request));
      const resolved = await query('UPDATE conflicts SET resolved_at=now(),resolution_note=$1 WHERE id=$2 AND user_id=$3 AND resolved_at IS NULL RETURNING id', [payload.note, conflictId, user.id]);
      if (!resolved.rowCount) throw problem(404, 'Conflict not found', 'The conflict does not exist or is already resolved.');
      return json({ conflict: { id: conflictId, resolved: true, note: payload.note } });
    }
    if (path === '/api/sync/status' && method === 'GET') {
      const result = await query('SELECT id,listing_id,platform,last_synced_at,last_sync_error,enabled FROM channel_links WHERE user_id=$1 AND deleted_at IS NULL ORDER BY last_synced_at DESC NULLS LAST LIMIT 100', [user.id]);
      return json({ links: result.rows, stalenessHours: 6 });
    }
    if (/^\/api\/listings\/[^/]+\/channels$/.test(path) && method === 'GET') {
      const listingId = path.split('/')[3]!;
      await ensureListing(user.id, listingId);
      const result = await query('SELECT id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at FROM channel_links WHERE user_id=$1 AND listing_id=$2 AND deleted_at IS NULL ORDER BY created_at', [user.id, listingId]);
      return json({ channelLinks: result.rows.map((row: Record<string, unknown>) => channelLinkShape(row)) });
    }
    if (/^\/api\/listings\/[^/]+\/channels$/.test(path) && method === 'PUT') {
      const listingId = path.split('/')[3]!;
      await ensureListing(user.id, listingId);
      const input = parse(channelLinkSchema, { ...(await body(request) as Record<string, unknown>), listingId });
      const url = await validateExternalUrl(input.feedUrl);
      const existing = await query<{ id: string }>('SELECT id FROM channel_links WHERE user_id=$1 AND listing_id=$2 AND platform=$3 AND deleted_at IS NULL', [user.id, listingId, input.platform]);
      if (existing.rows[0]) {
        const result = await query(`UPDATE channel_links SET feed_url=$1,enabled=$2,updated_at=now() WHERE id=$3 AND user_id=$4 RETURNING id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at`, [url.toString(), input.enabled, existing.rows[0].id, user.id]);
        return json({ channelLink: channelLinkShape(result.rows[0] as Record<string, unknown>) });
      }
      const result = await query(`INSERT INTO channel_links(id,user_id,listing_id,platform,feed_url,enabled) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,listing_id,platform,feed_url,enabled,last_synced_at,last_sync_error,created_at,updated_at`, [id('c'), user.id, listingId, input.platform, url.toString(), input.enabled]);
      return json({ channelLink: channelLinkShape(result.rows[0] as Record<string, unknown>) });
    }
    if (/^\/api\/channels\/[^/]+\/sync$/.test(path) && method === 'POST') {
      const channelId = path.split('/')[3]!;
      const link = await query<{ id: string; user_id: string; listing_id: string; platform: 'airbnb' | 'booking'; feed_url: string }>('SELECT id,user_id,listing_id,platform,feed_url FROM channel_links WHERE id=$1 AND user_id=$2 AND enabled=true AND deleted_at IS NULL', [channelId, user.id]);
      if (!link.rows[0]) throw problem(404, 'Channel link not found', 'The channel link does not exist or is disabled.');
      try { return json({ imported: await syncChannelLink(link.rows[0]) }); }
      catch (error) { throw problem(502, 'Calendar sync failed', error instanceof Error ? error.message : 'The channel feed could not be synced.'); }
    }
    result = await handleLedger(user, request, method, routeUrl); if (result) return result;
    if (path === '/api/analytics' && method === 'GET') return await handleAnalytics(user);
    if (path === '/api/tax' && method === 'GET') return await handleTax(user, routeUrl);
    if (/^\/api\/tax\/fy\/[^/]+\/export$/.test(path) && method === 'GET') {
      const fy = path.split('/')[4]!;
      if (!/^\d{4}-\d{2}$/.test(fy)) throw problem(400, 'Invalid financial year', 'Use a financial year such as 2026-27.');
      const result = await query<{ id: string; type: string; amount: string; currency: string; occurred_on: string; memo: string }>(`SELECT id,type,amount,currency,occurred_on::text,memo FROM ledger_entries WHERE user_id=$1 AND financial_year=$2 ORDER BY occurred_on,id`, [user.id, fy]);
      const format = routeUrl.searchParams.get('format') ?? 'csv';
      if (format !== 'csv') throw problem(400, 'Unsupported export format', 'The available tax export format is csv.');
      const lines = [['Entry ID','Type','Amount','Currency','Date','Memo'], ...result.rows.map(row => [row.id,row.type,row.amount,row.currency,row.occurred_on,row.memo])].map(row => row.map(csvCell).join(','));
      return new Response(`\uFEFF${lines.join('\r\n')}`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="stay-ledger-tax-${fy}.csv"`, 'cache-control': 'no-store' } });
    }
    if (path === '/api/audit' && method === 'GET') return await handleAudit(user, routeUrl);
    if (path === '/api/audit/verify' && method === 'GET') {
      const result = await query<{ id: string | number; hash: string; previous_hash: string | null }>(`SELECT id,hash,previous_hash FROM audit_log WHERE user_id=$1 OR user_id IS NULL ORDER BY id`, [user.id]);
      let previous: string | null = null, firstBreak: string | number | null = null;
      for (const row of result.rows) {
        if (row.previous_hash !== previous) { firstBreak = row.id; break; }
        previous = row.hash;
      }
      return json({ valid: firstBreak === null, firstBreak, rowsChecked: result.rows.length });
    }
    if (path === '/api/imports' && method === 'POST') return await handleImports(user, request);
    if ((path === '/api/export' || path === '/api/export/full') && method === 'GET') return await handleExport(user);
    if (path === '/api/settings') { result = await handleSettings(user, request, method); if (result) return result; }
    result = await handleCalendarExports(user, request, path, method); if (result) return result;
    if (path === '/api/ical/imports' && method === 'POST') return await handleCalendarImport(user, request);
    if (path === '/api/sync' && method === 'POST') return await handleSync(user);
    throw problem(404, 'Not Found', 'No API route matches this request.');
  } catch (error) {
    const known = error instanceof ApiError ? error : undefined;
    const status = known?.status ?? 500;
    const response: Record<string, unknown> = { type: known?.type ?? 'about:blank', title: known?.title ?? 'Internal Server Error', status, detail: known?.message ?? 'An unexpected error occurred.', instance: path, requestId };
    if (known?.errors) response.errors = known.errors;
    if (!known) console.error({ requestId, error });
    return new Response(JSON.stringify(response), { status, headers: { 'content-type': 'application/problem+json; charset=utf-8', 'cache-control': 'no-store', 'x-request-id': requestId } });
  }
}















