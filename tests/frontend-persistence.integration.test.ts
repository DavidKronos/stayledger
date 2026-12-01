import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { handleApi } from '../src/api.js';
import { closeDb, db } from '../src/db/pool.js';

const testDatabaseUrl = process.env.PERSISTENCE_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set PERSISTENCE_TEST_DATABASE_URL to run the frontend persistence integration suite.');
}

test('frontend listing and booking writes persist and can be fetched after reconnecting', async () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalSslMode = process.env.PGSSLMODE;
  const adminPool = new Pool({ connectionString: testDatabaseUrl });
  const schema = `stayledger_test_${randomUUID().replace(/-/g, '')}`;

  try {
    await closeDb();
    await adminPool.query(`CREATE SCHEMA "${schema}"`);

    const schemaUrl = new URL(testDatabaseUrl);
    schemaUrl.searchParams.set('options', `-c search_path=${schema},public`);
    process.env.DATABASE_URL = schemaUrl.toString();
    const sslMode = schemaUrl.searchParams.get('sslmode');
    if (sslMode) process.env.PGSSLMODE = sslMode;

    const migrationDirectory = join(process.cwd(), 'db', 'migrations');
    const migrationFiles = (await readdir(migrationDirectory))
      .filter(file => file.endsWith('.sql'))
      .sort();
    for (const file of migrationFiles) {
      const sql = (await readFile(join(migrationDirectory, file), 'utf8')).replace(/^\uFEFF/, '');
      await db().query(sql);
    }

    const accountId = randomUUID();
    const email = `frontend-persistence-${accountId}@example.test`;
    const password = `${randomUUID()}Aa1!`;
    const registerResponse = await handleApi(new Request('https://stayledger.test/api/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    }));
    assert.equal(registerResponse.status, 201, 'the test owner account should be created');

    const loginResponse = await handleApi(new Request('https://stayledger.test/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    }));
    assert.equal(loginResponse.status, 200, 'a newly registered account should be able to log in');

    const setCookie = registerResponse.headers.get('set-cookie');
    assert.ok(setCookie, 'registration should return the session cookie');
    const cookie = setCookie.split(';', 1)[0]!;

    const listingId = `frontend-listing-${accountId}`;
    const listingWrite = await handleApi(new Request('https://stayledger.test/api/v1/listings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        id: listingId,
        name: 'Persistence test listing',
        area: 'Test area',
        example: false
      })
    }));
    assert.equal(listingWrite.status, 201, 'the frontend-shaped listing write should be accepted');
    const savedListing = (await listingWrite.json() as { listing: { id: string } }).listing;
    assert.equal(savedListing.id, listingId, 'the backend should preserve the frontend listing id');

    const bookingId = `frontend-booking-${accountId}`;
    const checkInDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const checkIn = checkInDate.toISOString().slice(0, 10);
    checkInDate.setUTCDate(checkInDate.getUTCDate() + 2);
    const checkOut = checkInDate.toISOString().slice(0, 10);
    const bookingValues = {
      id: bookingId,
      listingId,
      platform: 'airbnb',
      guest: 'Persistence Test Guest',
      guests: 2,
      checkIn,
      checkOut,
      total: 12500,
      status: 'confirmed',
      ref: `TEST-${accountId}`,
      notes: 'Created by the persistence integration test',
      example: false
    };
    const bookingWrite = await handleApi(new Request('https://stayledger.test/api/v1/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(bookingValues)
    }));
    assert.equal(bookingWrite.status, 201, 'the frontend-shaped booking write should be accepted');
    const savedBooking = (await bookingWrite.json() as { booking: { id: string } }).booking;
    assert.equal(savedBooking.id, bookingId, 'the backend should preserve the frontend booking id');

    await closeDb();

    const listingRead = await handleApi(new Request('https://stayledger.test/api/v1/listings', {
      headers: { cookie }
    }));
    assert.equal(listingRead.status, 200);
    const listings = (await listingRead.json() as { listings: Array<Record<string, unknown>> }).listings;
    const fetchedListing = listings.find(listing => listing.id === listingId);
    assert.ok(fetchedListing, 'the saved listing should still be returned after the database pool reconnects');
    assert.equal(fetchedListing.name, 'Persistence test listing');
    assert.equal(fetchedListing.area, 'Test area');
    assert.equal(fetchedListing.example, false);
    assert.equal(typeof fetchedListing.createdAt, 'string');
    assert.equal(typeof fetchedListing.updatedAt, 'string');

    const bookingRead = await handleApi(new Request(`https://stayledger.test/api/v1/bookings?listingId=${encodeURIComponent(listingId)}&status=all&when=all`, {
      headers: { cookie }
    }));
    assert.equal(bookingRead.status, 200);
    const bookings = (await bookingRead.json() as { bookings: Array<Record<string, unknown>> }).bookings;
    const fetchedBooking = bookings.find(booking => booking.id === bookingId);
    assert.ok(fetchedBooking, 'the saved booking should still be returned after the database pool reconnects');
    assert.deepEqual(
      Object.fromEntries(Object.keys(bookingValues).map(key => [key, fetchedBooking[key]])),
      bookingValues
    );
    assert.equal(fetchedBooking.currency, 'INR');

    await db().query('UPDATE users SET password_hash=$1 WHERE email=$2', ['not-an-argon2-hash', email]);
    const malformedHashLogin = await handleApi(new Request('https://stayledger.test/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    }));
    assert.equal(malformedHashLogin.status, 401, 'malformed stored hashes should be treated as invalid credentials');
    assert.equal((await malformedHashLogin.json() as { title: string }).title, 'Invalid credentials');
  } finally {
    await closeDb();
    process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalSslMode === undefined) delete process.env.PGSSLMODE;
    else process.env.PGSSLMODE = originalSslMode;
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
  }
});
