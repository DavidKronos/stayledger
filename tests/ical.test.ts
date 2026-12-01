import assert from 'node:assert/strict';
import test from 'node:test';
import { makeICalendar, parseICalendar } from '../src/providers/ical.js';
import { csvCell, csvRowsToObjects, parseCsv } from '../src/domain/csv.js';

test('iCalendar parser reads events and unescapes summaries', () => {
  const source = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:external-1', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261204', 'SUMMARY:Guest\\, One', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.deepEqual(parseICalendar(source).map(event => [event.checkIn, event.checkOut, event.summary]), [['2026-12-01', '2026-12-04', 'Guest, One']]);
});

test('iCalendar parser marks cancelled and tentative events', () => {
  const source = ['BEGIN:VCALENDAR', 'METHOD:CANCEL', 'BEGIN:VEVENT', 'UID:cancelled-1', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261204', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.equal(parseICalendar(source)[0]?.status, 'cancelled');

  const tentative = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:pending-1', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261204', 'STATUS:TENTATIVE', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.equal(parseICalendar(tentative)[0]?.status, 'pending');
});

test('iCalendar exports do not disclose names and identify their own events', () => {
  const feed = makeICalendar([{ id: 'b-1', checkIn: '2026-12-01', checkOut: '2026-12-02', guest: 'Private Guest' }]);
  assert.doesNotMatch(feed, /Private Guest/);
  assert.match(feed, /X-STAYLEDGER-BOOKING-ID:b-1/);
  assert.deepEqual(parseICalendar(feed), []);
});

test('CSV supports quoted commas and formula escaping', () => {
  assert.deepEqual(csvRowsToObjects('Guest,Notes\r\n"Guest, One","said ""hello"""'), [{ Guest: 'Guest, One', Notes: 'said "hello"' }]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.equal(csvCell('=1+1'), "'=1+1");
});
