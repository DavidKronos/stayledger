export type Platform = 'airbnb' | 'booking';
export type BookingStatus = 'confirmed' | 'pending' | 'cancelled';

export interface Listing {
  id: string;
  name: string;
  area: string;
  example: boolean;
}

export interface Booking {
  id: string;
  listingId: string;
  platform: Platform;
  guest: string;
  guests: number;
  checkIn: string;
  checkOut: string;
  total: number;
  currency: string;
  status: BookingStatus;
  ref: string;
  notes: string;
  example: boolean;
  version?: number;
}

export interface Settings {
  currency: string;
  timezone: string;
  taxRate: number;
  updatedAt?: string;
}

export type LedgerEntryType = 'income' | 'expense' | 'tax' | 'adjustment';

export interface LedgerEntry {
  id: string;
  bookingId: string | null;
  listingId?: string | null;
  type: LedgerEntryType | string;
  description: string;
  amount: number;
  currency: string;
  occurredOn: string;
  createdAt: string;
  reversesEntryId?: string;
  memo?: string;
}

export interface ChannelLink {
  id: string;
  listingId: string;
  platform: Platform;
  feedUrl: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CalendarExport {
  id: string;
  listingId: string;
  listingName?: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface ImportResult {
  imported: number;
  errors: Array<{ row: number; message: string }>;
}

export interface Analytics {
  summary: {
    bookings: number;
    staysNow: number;
    payout: number | null;
    payoutByCurrency: Array<{ currency: string; payout: number }>;
  };
  channels: Array<{ platform: Platform; currency: string; bookings: number; payout: number }>;
  monthly: Array<{ month: string; currency: string; bookings: number; payout: number }>;
  listings: Array<{ id: string; name: string; currency: string; bookings: number; payout: number }>;
}

export interface TaxEstimate {
  year: number;
  taxRate: number;
  currencies: Array<{
    currency: string;
    income: number;
    expenses: number;
    taxableIncome: number;
    taxPaid: number;
    estimatedTax: number;
  }>;
}

export interface AuditEvent {
  id: number | string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
  previousHash: string | null;
  hash: string;
}

export interface ApiProblem {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  errors?: Array<{ path?: string; message: string }>;
  requestId?: string;
}
