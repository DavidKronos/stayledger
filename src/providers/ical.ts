export interface ICalEvent { uid: string; checkIn: string; checkOut: string; summary: string; status: 'confirmed' | 'pending' | 'cancelled'; isStayLedger: boolean }
const ymd = (value: string): string => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
function dateValue(value: string): string | undefined {
  const raw = value.trim();
  const date = raw.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!date) return undefined;
  return `${date[1]}-${date[2]}-${date[3]}`;
}
function unescapeIcal(value: string): string {
  return value.replace(/\\[nN]/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}
export function parseICalendar(source: string): ICalEvent[] {
  if (source.length > 1_000_000) throw new Error('Calendar feed exceeds 1 MB.');
  const unfolded = source.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: ICalEvent[] = [];
  let current: Record<string, string> | undefined;
  let calendarMethod = '';
  for (const line of unfolded) {
    if (line.startsWith('METHOD:')) calendarMethod = line.slice(7).trim().toUpperCase();
    if (line === 'BEGIN:VEVENT') { current = {}; continue; }
    if (line === 'END:VEVENT') {
      if (!current) continue;
      const uid = current.UID ?? '';
      const checkIn = dateValue(current.DTSTART ?? '');
      const checkOut = dateValue(current.DTEND ?? '');
      const summary = unescapeIcal(current.SUMMARY ?? 'Imported booking').slice(0, 200) || 'Imported booking';
      const isStayLedger = Boolean(current['X-STAYLEDGER-BOOKING-ID']) || uid.toLowerCase().endsWith('@stayledger');
      const status = calendarMethod === 'CANCEL' || current.STATUS === 'CANCELLED' ? 'cancelled' : current.STATUS === 'TENTATIVE' ? 'pending' : 'confirmed';
      if (uid && !isStayLedger && (status === 'cancelled' || (checkIn && checkOut && checkOut > checkIn))) {
        events.push({ uid, checkIn: checkIn ?? '', checkOut: checkOut ?? '', summary, status, isStayLedger });
      }
      current = undefined;
      continue;
    }
    if (!current) continue;
    const split = line.indexOf(':');
    if (split < 1) continue;
    const propertyName = line.slice(0, split).split(';')[0]?.toUpperCase();
    if (propertyName) current[propertyName] = line.slice(split + 1).trim();
  }
  return events;
}
function escapeIcal(value: string): string { return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;'); }
function toIcalDate(value: string): string { return value.replace(/-/g, ''); }
export function makeICalendar(bookings: Array<{ id: string; checkIn: string; checkOut: string; guest?: string; ref?: string; status?: string }>, name = 'Stay Ledger'): string {
  const events = bookings.filter(booking => booking.status !== 'cancelled').map(booking => [
    'BEGIN:VEVENT', `UID:${escapeIcal(booking.id)}@stayledger`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
    `DTSTART;VALUE=DATE:${toIcalDate(booking.checkIn)}`, `DTEND;VALUE=DATE:${toIcalDate(booking.checkOut)}`,
    `SUMMARY:${escapeIcal(booking.guest ? 'Unavailable' : 'Unavailable')}`, `X-STAYLEDGER-BOOKING-ID:${escapeIcal(booking.id)}`, 'END:VEVENT'
  ].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Stay Ledger//Calendar 1.0//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeIcal(name)}`, ...events, 'END:VCALENDAR', ''].join('\r\n');
}
