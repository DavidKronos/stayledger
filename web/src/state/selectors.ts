import type { Booking, Listing } from '../api/types.js';

export interface BookingDerivation {
  active: Booking[];
  pairs: Array<[Booking, Booking]>;
  clash: Record<string, true>;
  lane: Record<string, number>;
  laneCount: Record<string, number>;
  pending: number;
}

export function deriveBookings(listings: Listing[], bookings: Booking[]): BookingDerivation {
  const byListing: Record<string, Booking[]> = {};
  const active: Booking[] = [];
  const pairs: Array<[Booking, Booking]> = [];
  const clash: Record<string, true> = {};
  const lane: Record<string, number> = {};
  const laneCount: Record<string, number> = {};
  let pending = 0;

  for (const listing of listings) byListing[listing.id] = [];
  for (const booking of bookings) {
    if (booking.status === 'cancelled' || booking.checkOut <= booking.checkIn || !byListing[booking.listingId]) continue;
    active.push(booking);
    byListing[booking.listingId]!.push(booking);
    if (booking.status === 'pending') pending += 1;
  }

  for (const listingId of Object.keys(byListing)) {
    const stays = byListing[listingId]!;
    stays.sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.checkOut.localeCompare(b.checkOut));
    for (let first = 0; first < stays.length; first += 1) {
      for (let second = first + 1; second < stays.length; second += 1) {
        if (stays[second]!.checkIn >= stays[first]!.checkOut) break;
        pairs.push([stays[first]!, stays[second]!]);
        clash[stays[first]!.id] = true;
        clash[stays[second]!.id] = true;
      }
    }

    const laneEnds: string[] = [];
    for (const booking of stays) {
      let availableLane = laneEnds.findIndex(end => end <= booking.checkIn);
      if (availableLane < 0) {
        availableLane = laneEnds.length;
        laneEnds.push(booking.checkOut);
      } else {
        laneEnds[availableLane] = booking.checkOut;
      }
      lane[booking.id] = availableLane;
    }
    laneCount[listingId] = Math.max(1, laneEnds.length);
  }

  return { active, pairs, clash, lane, laneCount, pending };
}
