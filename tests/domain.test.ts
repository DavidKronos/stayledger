import assert from 'node:assert/strict';
import test from 'node:test';
import { bookingSchema, listingSchema } from '../src/domain/schemas.js';

test('legacy booking shape validates with platform and date fields', () => {
  const booking = bookingSchema.parse({ listingId: 'l-1', platform: 'airbnb', guest: 'A. Guest', guests: 2, checkIn: '2026-12-10', checkOut: '2026-12-12', total: '1200', currency: 'INR', status: 'confirmed', ref: 'ABC', notes: '', example: false });
  assert.equal(booking.listingId, 'l-1');
  assert.equal(booking.total, 1200);
  assert.equal(booking.guests, 2);
});

test('booking dates must be real and checkout must follow check-in', () => {
  assert.throws(() => bookingSchema.parse({ listingId: 'l-1', platform: 'booking', guest: 'Guest', checkIn: '2026-02-31', checkOut: '2026-03-02', total: 0 }));
  assert.throws(() => bookingSchema.parse({ listingId: 'l-1', platform: 'booking', guest: 'Guest', checkIn: '2026-12-12', checkOut: '2026-12-12', total: 0 }));
});

test('listing retains the legacy name and area shape', () => {
  assert.deepEqual(listingSchema.parse({ name: 'Hillside Studio' }), { name: 'Hillside Studio', area: '', example: false });
});
