import type {
  Analytics,
  ApiProblem,
  AuditEvent,
  Booking,
  CalendarExport,
  ChannelLink,
  ImportResult,
  LedgerEntry,
  LedgerEntryType,
  Listing,
  Settings,
  TaxEstimate
} from './types.js';
import { isIsoDate } from '../lib/dates.js';

// Vite injects this frontend-only flag; NodeNext treats this file as CommonJS during type-checking.
// @ts-expect-error Vite replaces import.meta.env at build time.
export const isMockMode = import.meta.env.VITE_MOCK === '1';
const MOCK_MODE = isMockMode;
const MOCK_USER = { id: 'demo-user', email: 'demo@stayledger.local' };
const mockState: {
  authenticated: boolean;
  listings: Listing[];
  bookings: Booking[];
  ledger: LedgerEntry[];
  channelLinks: ChannelLink[];
  calendarExports: CalendarExport[];
  settings: Settings;
} = {
  authenticated: true,
  listings: [
    { id: 'demo-listing-1', name: 'Hillside Studio', area: 'North Shore', example: true },
    { id: 'demo-listing-2', name: 'Garden Apartment', area: 'Old Town', example: true }
  ],
  bookings: [],
  ledger: [
    { id: 'demo-entry-1', bookingId: 'demo-booking-1', type: 'income', description: 'Avery Morgan booking payout', amount: 18500, currency: 'INR', occurredOn: mockDate(1), createdAt: new Date().toISOString() },
    { id: 'demo-entry-2', bookingId: null, type: 'expense', description: 'Linen replacement', amount: 1250, currency: 'INR', occurredOn: mockDate(-4), createdAt: new Date().toISOString() }
  ],
  channelLinks: [],
  calendarExports: [],
  settings: { currency: 'INR', timezone: 'Asia/Kolkata', taxRate: 0 }
};

function mockDate(offset: number): string {
  const date = new Date();
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() + offset))
    .toISOString()
    .slice(0, 10);
}

if (MOCK_MODE) {
  mockState.bookings = [
    {
      id: 'demo-booking-1',
      listingId: 'demo-listing-1',
      platform: 'airbnb',
      guest: 'Avery Morgan',
      guests: 2,
      checkIn: mockDate(1),
      checkOut: mockDate(5),
      total: 18500,
      currency: 'INR',
      status: 'confirmed',
      ref: 'HM4Q7X2K9A',
      notes: '',
      example: true,
      version: 1
    },
    {
      id: 'demo-booking-2',
      listingId: 'demo-listing-1',
      platform: 'booking',
      guest: 'Riley Chen',
      guests: 1,
      checkIn: mockDate(3),
      checkOut: mockDate(6),
      total: 14200,
      currency: 'INR',
      status: 'pending',
      ref: '3471920856',
      notes: 'Overlaps with another reservation',
      example: true,
      version: 1
    },
    {
      id: 'demo-booking-3',
      listingId: 'demo-listing-2',
      platform: 'airbnb',
      guest: 'Jordan Patel',
      guests: 3,
      checkIn: mockDate(-1),
      checkOut: mockDate(2),
      total: 22600,
      currency: 'INR',
      status: 'confirmed',
      ref: 'AB7N5K2P1M',
      notes: '',
      example: true,
      version: 1
    }
  ];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: ApiProblem;

  constructor(status: number, problem: ApiProblem) {
    super(problem.detail || problem.title || `Request failed (${status}).`);
    this.name = 'ApiError';
    this.status = status;
    this.problem = problem;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
    credentials: 'include'
  });

  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent('stayledger:unauthorized'));
  }

  if (!response.ok) {
    const problem = await response.json().catch(() => ({})) as ApiProblem;
    throw new ApiError(response.status, problem);
  }

  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

function csvRecords(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index]!;
    if (quoted && character === '"' && csv[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === ',') {
      row.push(cell);
      cell = '';
    } else if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
      row.push(cell);
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

function normalizedField(record: Record<string, string>, ...aliases: string[]): string {
  const normalized = new Map(Object.entries(record).map(([key, value]) => [
    key.toLowerCase().replace(/[^a-z0-9]/g, ''),
    value.trim()
  ]));
  for (const alias of aliases) {
    const value = normalized.get(alias.toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (value !== undefined) return value;
  }
  return '';
}

function createMockAnalytics(): Analytics {
  const active = mockState.bookings.filter(booking => booking.status !== 'cancelled');
  const sumByCurrency = new Map<string, number>();
  const channelTotals = new Map<string, { bookings: number; payout: number }>();
  const monthlyTotals = new Map<string, { bookings: number; payout: number }>();
  const listingTotals = new Map<string, { bookings: number; payout: number }>();
  const today = mockDate(0);
  for (const booking of active) {
    sumByCurrency.set(booking.currency, (sumByCurrency.get(booking.currency) || 0) + booking.total);
    const channelKey = `${booking.platform}:${booking.currency}`;
    const channel = channelTotals.get(channelKey) || { bookings: 0, payout: 0 };
    channel.bookings += 1;
    channel.payout += booking.total;
    channelTotals.set(channelKey, channel);
    const monthKey = `${booking.checkIn.slice(0, 7)}:${booking.currency}`;
    const month = monthlyTotals.get(monthKey) || { bookings: 0, payout: 0 };
    month.bookings += 1;
    month.payout += booking.total;
    monthlyTotals.set(monthKey, month);
    const listingKey = `${booking.listingId}:${booking.currency}`;
    const listing = listingTotals.get(listingKey) || { bookings: 0, payout: 0 };
    listing.bookings += 1;
    listing.payout += booking.total;
    listingTotals.set(listingKey, listing);
  }
  const payoutByCurrency = [...sumByCurrency].map(([currency, payout]) => ({ currency, payout }));
  return {
    summary: {
      bookings: active.length,
      staysNow: active.filter(booking => booking.checkIn <= today && booking.checkOut > today).length,
      payout: payoutByCurrency.length === 1 ? payoutByCurrency[0]!.payout : payoutByCurrency.length === 0 ? 0 : null,
      payoutByCurrency
    },
    channels: [...channelTotals].map(([key, totals]) => {
      const [platform, currency] = key.split(':') as ['airbnb' | 'booking', string];
      return { platform, currency, ...totals };
    }),
    monthly: [...monthlyTotals].map(([key, totals]) => {
      const [month, currency] = key.split(':');
      return { month: month!, currency: currency!, ...totals };
    }).sort((a, b) => b.month.localeCompare(a.month)),
    listings: [...listingTotals].map(([key, totals]) => {
      const [listingId, currency] = key.split(':');
      return { id: listingId!, name: mockState.listings.find(listing => listing.id === listingId)?.name || 'Unknown listing', currency: currency!, ...totals };
    })
  };
}

function createMockTaxEstimate(year: number): TaxEstimate {
  const currencies = new Map<string, { income: number; expenses: number; taxPaid: number }>();
  for (const entry of mockState.ledger) {
    if (entry.occurredOn.slice(0, 4) !== String(year)) continue;
    const totals = currencies.get(entry.currency) || { income: 0, expenses: 0, taxPaid: 0 };
    if (entry.type === 'income') totals.income += entry.amount;
    if (entry.type === 'expense') totals.expenses += entry.amount;
    if (entry.type === 'tax') totals.taxPaid += entry.amount;
    currencies.set(entry.currency, totals);
  }
  return {
    year,
    taxRate: mockState.settings.taxRate,
    currencies: [...currencies].map(([currency, totals]) => {
      const taxableIncome = Math.max(0, totals.income - totals.expenses);
      return { currency, ...totals, taxableIncome, estimatedTax: taxableIncome * mockState.settings.taxRate / 100 };
    })
  };
}

export const api = {
  async session(): Promise<{ user: { id: string; email: string } | null }> {
    if (MOCK_MODE) return { user: mockState.authenticated ? MOCK_USER : null };
    return request('/auth/me');
  },
  async login(email: string, password: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.authenticated = true;
      return;
    }
    await request('/auth/login', {
      method: 'POST',
      body: jsonBody({ email, password })
    });
  },
  async logout(): Promise<void> {
    if (MOCK_MODE) {
      mockState.authenticated = false;
      return;
    }
    await request('/auth/logout', { method: 'POST' });
  },
  async listings(): Promise<Listing[]> {
    if (MOCK_MODE) return clone(mockState.listings);
    const result = await request<{ listings: Listing[] }>('/listings');
    return result.listings;
  },
  async bookings(): Promise<Booking[]> {
    if (MOCK_MODE) return clone(mockState.bookings);
    const result = await request<{ bookings: Booking[] }>('/bookings?status=all&when=all');
    return result.bookings;
  },
  async settings(): Promise<Settings> {
    if (MOCK_MODE) return clone(mockState.settings);
    const result = await request<{ settings: Settings }>('/settings');
    return result.settings;
  },
  async createListing(listing: Listing): Promise<Listing> {
    if (MOCK_MODE) {
      mockState.listings.push(clone(listing));
      return clone(listing);
    }
    const result = await request<{ listing: Listing }>('/listings', {
      method: 'POST',
      body: jsonBody(listing)
    });
    return result.listing;
  },
  async updateListing(listing: Listing): Promise<Listing> {
    if (MOCK_MODE) {
      mockState.listings = mockState.listings.map(item => item.id === listing.id ? clone(listing) : item);
      return clone(listing);
    }
    const result = await request<{ listing: Listing }>(`/listings/${encodeURIComponent(listing.id)}`, {
      method: 'PATCH',
      body: jsonBody({
        name: listing.name,
        area: listing.area,
        example: listing.example
      })
    });
    return result.listing;
  },
  async deleteListing(id: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.listings = mockState.listings.filter(item => item.id !== id);
      return;
    }
    await request(`/listings/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async createBooking(booking: Booking): Promise<Booking> {
    if (MOCK_MODE) {
      mockState.bookings.push(clone(booking));
      return clone(booking);
    }
    const result = await request<{ booking: Booking }>('/bookings', {
      method: 'POST',
      body: jsonBody(booking)
    });
    return result.booking;
  },
  async updateBooking(booking: Booking): Promise<Booking> {
    if (MOCK_MODE) {
      const saved = { ...clone(booking), version: (booking.version || 0) + 1 };
      mockState.bookings = mockState.bookings.map(item => item.id === booking.id ? saved : item);
      return clone(saved);
    }
    const { id, version: _version, ...payload } = booking;
    const result = await request<{ booking: Booking }>(`/bookings/${encodeURIComponent(booking.id)}`, {
      method: 'PATCH',
      headers: booking.version ? { 'if-match': String(booking.version) } : undefined,
      body: jsonBody(payload)
    });
    return result.booking;
  },
  async deleteBooking(id: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.bookings = mockState.bookings.filter(item => item.id !== id);
      return;
    }
    await request(`/bookings/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async updateCurrency(currency: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.settings.currency = currency;
      return;
    }
    await request('/settings', {
      method: 'PUT',
      body: jsonBody({ currency })
    });
  },
  async updateSettings(patch: Partial<Pick<Settings, 'currency' | 'timezone' | 'taxRate'>>): Promise<Settings> {
    if (MOCK_MODE) {
      mockState.settings = { ...mockState.settings, ...patch };
      return clone(mockState.settings);
    }
    const result = await request<{ settings: Settings }>('/settings', {
      method: 'PUT',
      body: jsonBody(patch)
    });
    return result.settings;
  },
  async ledger(from?: string, to?: string): Promise<LedgerEntry[]> {
    if (MOCK_MODE) {
      return clone(mockState.ledger.filter(entry => (!from || entry.occurredOn >= from) && (!to || entry.occurredOn <= to)));
    }
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const result = await request<{ entries: LedgerEntry[] }>(`/ledger${params.size ? `?${params}` : ''}`);
    return result.entries;
  },
  async createLedgerEntry(entry: {
    bookingId?: string | null;
    type: LedgerEntryType;
    description: string;
    amount: number;
    currency: string;
    occurredOn: string;
  }): Promise<LedgerEntry> {
    if (MOCK_MODE) {
      const saved: LedgerEntry = { ...entry, id: `demo-entry-${Date.now()}`, bookingId: entry.bookingId || null, createdAt: new Date().toISOString() };
      mockState.ledger.unshift(saved);
      return clone(saved);
    }
    const result = await request<{ entry: LedgerEntry }>('/ledger', { method: 'POST', body: jsonBody(entry) });
    return result.entry;
  },
  async reverseLedgerEntry(entryId: string, memo: string): Promise<LedgerEntry> {
    if (MOCK_MODE) {
      const original = mockState.ledger.find(entry => entry.id === entryId);
      if (!original) throw new Error('Ledger entry not found.');
      const reversal: LedgerEntry = {
        id: `demo-entry-${Date.now()}`,
        bookingId: original.bookingId,
        type: 'adjustment',
        description: `Reversal of ${original.id}`,
        amount: -original.amount,
        currency: original.currency,
        occurredOn: original.occurredOn,
        createdAt: new Date().toISOString(),
        reversesEntryId: original.id,
        memo
      };
      mockState.ledger.unshift(reversal);
      return clone(reversal);
    }
    const result = await request<{ entry: LedgerEntry }>(`/ledger/${encodeURIComponent(entryId)}/reverse`, {
      method: 'POST',
      body: jsonBody({ memo })
    });
    return result.entry;
  },
  async importCsv(csv: string): Promise<ImportResult> {
    if (MOCK_MODE) {
      const [header, ...rows] = csvRecords(csv.replace(/^\uFEFF/, ''));
      if (!header) return { imported: 0, errors: [{ row: 1, message: 'CSV needs a header row.' }] };
      let imported = 0;
      const errors: ImportResult['errors'] = [];
      for (const [index, values] of rows.entries()) {
        const row = Object.fromEntries(header.map((key, column) => [key, values[column] || '']));
        const listingRaw = normalizedField(row, 'listingId', 'Listing');
        const listing = mockState.listings.find(item => item.id === listingRaw || item.name.toLowerCase() === listingRaw.toLowerCase());
        const amount = Number(normalizedField(row, 'total', 'Payout'));
        const checkIn = normalizedField(row, 'checkIn', 'Check-in');
        const checkOut = normalizedField(row, 'checkOut', 'Check-out');
        const guest = normalizedField(row, 'guest', 'Guest');
        const platformRaw = normalizedField(row, 'platform', 'Channel').toLowerCase();
        const statusRaw = normalizedField(row, 'status', 'Status').toLowerCase();
        const platform = platformRaw.includes('booking') ? 'booking' : platformRaw.includes('airbnb') ? 'airbnb' : null;
        const ref = normalizedField(row, 'ref', 'Confirmation code');
        const duplicate = ref && mockState.bookings.some(item => item.listingId === listing?.id && item.platform === platform && item.ref === ref);
        if (!listing || !guest || !Number.isFinite(amount) || !isIsoDate(checkIn) || !isIsoDate(checkOut) || checkOut <= checkIn || !platform || !['confirmed', 'pending', 'cancelled'].includes(statusRaw || 'confirmed') || duplicate) {
          errors.push({ row: index + 2, message: duplicate ? 'Duplicate confirmation code or existing booking.' : 'Listing, guest, channel, dates, amount, or status is invalid.' });
          continue;
        }
        mockState.bookings.push({
          id: `demo-import-${Date.now()}-${index}`,
          listingId: listing.id,
          platform,
          guest,
          guests: Math.max(1, Number(normalizedField(row, 'guests', 'Guests')) || 1),
          checkIn,
          checkOut,
          total: amount,
          currency: (normalizedField(row, 'currency', 'Currency') || mockState.settings.currency).toUpperCase(),
          status: (statusRaw || 'confirmed') as Booking['status'],
          ref,
          notes: normalizedField(row, 'notes', 'Notes'),
          example: false,
          version: 1
        });
        imported += 1;
      }
      return { imported, errors };
    }
    return request<ImportResult>('/imports', {
      method: 'POST',
      headers: { 'content-type': 'text/csv' },
      body: csv
    });
  },
  async analytics(): Promise<Analytics> {
    if (MOCK_MODE) return createMockAnalytics();
    return request('/analytics');
  },
  async taxEstimate(year: number): Promise<TaxEstimate> {
    if (MOCK_MODE) return createMockTaxEstimate(year);
    return request(`/tax?year=${year}`);
  },
  async audit(): Promise<AuditEvent[]> {
    if (MOCK_MODE) return [];
    const result = await request<{ events: AuditEvent[] }>('/audit?limit=100');
    return result.events;
  },
  async verifyAudit(): Promise<{ valid: boolean; firstBreak: string | number | null; rowsChecked: number }> {
    if (MOCK_MODE) return { valid: true, firstBreak: null, rowsChecked: 0 };
    return request('/audit/verify');
  },
  async syncStatus(): Promise<{ links: ChannelLink[]; stalenessHours: number }> {
    if (MOCK_MODE) return { links: clone(mockState.channelLinks), stalenessHours: 6 };
    const result = await request<{
      links: Array<{
        id: string;
        listing_id: string;
        platform: 'airbnb' | 'booking';
        last_synced_at: string | null;
        last_sync_error: string | null;
        enabled: boolean;
      }>;
      stalenessHours: number;
    }>('/sync/status');
    return {
      links: result.links.map(link => ({
        id: link.id,
        listingId: link.listing_id,
        platform: link.platform,
        feedUrl: '',
        lastSyncedAt: link.last_synced_at,
        lastSyncError: link.last_sync_error,
        enabled: link.enabled
      })),
      stalenessHours: result.stalenessHours
    };
  },
  async channelLinks(): Promise<ChannelLink[]> {
    if (MOCK_MODE) return clone(mockState.channelLinks);
    const result = await request<{ channelLinks: ChannelLink[] }>('/channel-links');
    return result.channelLinks;
  },
  async createChannelLink(link: Pick<ChannelLink, 'listingId' | 'platform' | 'feedUrl' | 'enabled'>): Promise<ChannelLink> {
    if (MOCK_MODE) {
      const saved: ChannelLink = { ...link, id: `demo-channel-${Date.now()}`, lastSyncedAt: null, lastSyncError: null };
      mockState.channelLinks.push(saved);
      return clone(saved);
    }
    const result = await request<{ channelLink: ChannelLink }>('/channel-links', { method: 'POST', body: jsonBody(link) });
    return result.channelLink;
  },
  async deleteChannelLink(id: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.channelLinks = mockState.channelLinks.filter(link => link.id !== id);
      return;
    }
    await request(`/channel-links/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async syncAll(): Promise<{ links: number; imported: number; failed: number }> {
    if (MOCK_MODE) return { links: mockState.channelLinks.filter(link => link.enabled).length, imported: 0, failed: 0 };
    return request('/sync', { method: 'POST' });
  },
  async syncChannel(id: string): Promise<{ imported: number }> {
    if (MOCK_MODE) {
      const link = mockState.channelLinks.find(item => item.id === id);
      if (!link || !link.enabled) throw new Error('Channel link not found or disabled.');
      link.lastSyncedAt = new Date().toISOString();
      link.lastSyncError = null;
      return { imported: 0 };
    }
    return request(`/channels/${encodeURIComponent(id)}/sync`, { method: 'POST' });
  },
  async calendarExports(): Promise<CalendarExport[]> {
    if (MOCK_MODE) return clone(mockState.calendarExports);
    const result = await request<{ exports: CalendarExport[] }>('/ical/exports');
    return result.exports;
  },
  async createCalendarExport(listingId: string, platform: 'airbnb' | 'booking'): Promise<{ export: { id: string; listingId: string; url: string; token: string } }> {
    if (MOCK_MODE) {
      const token = `demo-${Date.now().toString(36)}`;
      const created = { id: `demo-export-${Date.now()}`, listingId, url: `/api/v1/ical/${token}`, token };
      mockState.calendarExports.unshift({ id: created.id, listingId, listingName: mockState.listings.find(item => item.id === listingId)?.name, createdAt: new Date().toISOString(), revokedAt: null });
      return { export: created };
    }
    return request('/ical/exports', { method: 'POST', body: jsonBody({ listingId, platform }) });
  },
  async deleteCalendarExport(id: string): Promise<void> {
    if (MOCK_MODE) {
      mockState.calendarExports = mockState.calendarExports.map(item => item.id === id ? { ...item, revokedAt: new Date().toISOString() } : item);
      return;
    }
    await request(`/ical/exports/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
};
