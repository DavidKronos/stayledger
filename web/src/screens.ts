import { api } from './api/client.js';
import type {
  Analytics,
  AuditEvent,
  CalendarExport,
  ChannelLink,
  LedgerEntry,
  Listing,
  ImportResult,
  Settings,
  TaxEstimate
} from './api/types.js';
import { formatMoney } from './lib/money.js';

type ScreenKey = 'dashboard' | 'ledger' | 'imports' | 'analytics' | 'sync' | 'audit' | 'settings';

const moduleScreenNode = document.querySelector<HTMLElement>('#moduleScreen');
const dashboardScreenNode = document.querySelector<HTMLElement>('#dashboardScreen');
const navigationNode = document.querySelector<HTMLElement>('#primaryNav');
if (!moduleScreenNode || !dashboardScreenNode || !navigationNode) throw new Error('The main navigation shell is missing.');
const moduleScreen: HTMLElement = moduleScreenNode;
const dashboardScreen: HTMLElement = dashboardScreenNode;
const navigation: HTMLElement = navigationNode;

let activeScreen: ScreenKey = 'dashboard';
let toastTimer = 0;
let freshCalendarUrl = '';
let lastImportResult: ImportResult | null = null;

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]!);
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? escapeHtml(value) : date.toLocaleString();
}

function currency(amount: number, code: string): string {
  return formatMoney(amount, code);
}

function notify(message: string): void {
  const toast = document.querySelector<HTMLElement>('#toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 2600);
}

function emitDataChanged(): void {
  window.dispatchEvent(new CustomEvent('stayledger:data-changed'));
}

function setScreenHtml(title: string, description: string, body: string, actions = ''): void {
  moduleScreen.innerHTML = `<header class="screen-header">
    <div><h2>${escapeHtml(title)}</h2><p class="sub">${escapeHtml(description)}</p></div>
    ${actions ? `<div class="actions">${actions}</div>` : ''}
  </header>${body}`;
}

function setError(error: unknown): void {
  const message = error instanceof Error ? error.message : 'Something went wrong. Please try again.';
  moduleScreen.innerHTML = `<section class="panel state error-state" role="alert">
    <h2>Could not load this screen</h2><p>${escapeHtml(message)}</p>
    <button class="btn" type="button" data-module-action="retry">Try again</button>
  </section>`;
}

function setLoading(screen: ScreenKey): void {
  const labels: Record<ScreenKey, string> = {
    dashboard: 'Dashboard',
    ledger: 'Ledger',
    imports: 'Imports',
    analytics: 'Analytics',
    sync: 'Sync',
    audit: 'Audit',
    settings: 'Settings'
  };
  moduleScreen.innerHTML = `<section class="panel state" role="status"><p>Loading ${labels[screen].toLowerCase()}…</p></section>`;
}

async function showScreen(screen: ScreenKey): Promise<void> {
  activeScreen = screen;
  for (const button of navigation.querySelectorAll<HTMLButtonElement>('[data-screen]')) {
    const active = button.dataset.screen === screen;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  dashboardScreen.hidden = screen !== 'dashboard';
  moduleScreen.hidden = screen === 'dashboard';
  if (screen === 'dashboard') return;

  setLoading(screen);
  try {
    switch (screen) {
      case 'ledger': await renderLedger(); break;
      case 'imports': renderImports(); break;
      case 'analytics': await renderAnalytics(); break;
      case 'sync': await renderSync(); break;
      case 'audit': await renderAudit(); break;
      case 'settings': await renderSettings(); break;
    }
  } catch (error) {
    setError(error);
  }
}

function renderLedgerRows(entries: LedgerEntry[]): string {
  if (!entries.length) return '<tr><td colspan="5"><div class="empty-state">No ledger entries for this date range.</div></td></tr>';
  return entries.map(entry => `<tr>
    <td>${escapeHtml(entry.occurredOn)}</td>
    <td><span class="chip ledger-${escapeHtml(entry.type)}">${escapeHtml(entry.type)}</span></td>
    <td>${escapeHtml(entry.description)}${entry.bookingId ? `<small class="sub">Booking ${escapeHtml(entry.bookingId)}</small>` : ''}</td>
    <td class="num">${escapeHtml(currency(entry.amount, entry.currency))}</td>
    <td>${['income', 'expense', 'tax'].includes(entry.type)
      ? `<div class="reverse-controls"><button class="btn sm" type="button" data-module-action="show-reversal" data-id="${escapeHtml(entry.id)}">Reverse</button>
        <form class="reverse-form" data-form="ledger-reverse" data-entry-id="${escapeHtml(entry.id)}" hidden>
          <label class="field"><span>Reason for reversal</span><input name="memo" maxlength="1000" required></label>
          <button class="btn sm primary" type="submit">Add reversal</button>
          <button class="btn sm" type="button" data-module-action="cancel-reversal">Cancel</button>
        </form></div>`
      : '<span class="sub">Append-only</span>'}</td>
  </tr>`).join('');
}

async function renderLedger(from = '', to = ''): Promise<void> {
  const [entries, bookings, settings] = await Promise.all([
    api.ledger(from || undefined, to || undefined),
    api.bookings(),
    api.settings()
  ]);
  const bookingOptions = bookings.map(booking => `<option value="${escapeHtml(booking.id)}">${escapeHtml(booking.guest)} · ${escapeHtml(booking.checkIn)}</option>`).join('');
  setScreenHtml('Ledger', 'Record income, expenses, and tax payments. Reversals append a correcting entry; existing entries are never edited.', `
    <section class="panel">
      <div class="ph"><h3>New entry</h3><span class="sub">All amounts retain their selected currency.</span></div>
      <form class="module-form" data-form="ledger">
        <div class="screen-form-grid">
          <label class="field"><span>Type</span><select name="type" required>
            <option value="income">Income</option><option value="expense">Expense</option><option value="tax">Tax paid</option><option value="adjustment">Adjustment</option>
          </select></label>
          <label class="field"><span>Description</span><input name="description" maxlength="300" required></label>
          <label class="field"><span>Amount</span><input name="amount" type="number" step="0.01" required></label>
          <label class="field"><span>Currency</span><input name="currency" value="${escapeHtml(settings.currency)}" minlength="3" maxlength="3" pattern="[A-Za-z]{3}" required></label>
          <label class="field"><span>Date</span><input name="occurredOn" type="date" required></label>
          <label class="field"><span>Related booking <small>(optional)</small></span><select name="bookingId"><option value="">No booking</option>${bookingOptions}</select></label>
        </div>
        <div class="form-actions"><button class="btn primary" type="submit">Add ledger entry</button></div>
      </form>
    </section>
    <section class="panel">
      <div class="ph"><h3>Entries</h3><span class="sub">${entries.length} shown · up to 1,000 per request</span></div>
      <form class="filters date-filter" data-form="ledger-filter">
        <label class="field"><span>From</span><input name="from" type="date" value="${escapeHtml(from)}"></label>
        <label class="field"><span>To</span><input name="to" type="date" value="${escapeHtml(to)}"></label>
        <button class="btn" type="submit">Apply dates</button>
        <button class="btn" type="button" data-module-action="clear-ledger-filter">Clear</button>
      </form>
      <div class="tbl-wrap"><table class="module-table">
        <thead><tr><th>Date</th><th>Type</th><th>Description</th><th class="num">Amount</th><th>Action</th></tr></thead>
        <tbody>${renderLedgerRows(entries)}</tbody>
      </table></div>
    </section>`);
  const dateInput = moduleScreen.querySelector<HTMLInputElement>('form[data-form="ledger"] input[name="occurredOn"]');
  if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
}

function renderImports(): void {
  const importSummary = lastImportResult
    ? `<h3>Last import</h3><p>${lastImportResult.imported} booking${lastImportResult.imported === 1 ? '' : 's'} imported · ${lastImportResult.errors.length} issue${lastImportResult.errors.length === 1 ? '' : 's'}.</p>
      ${lastImportResult.errors.length
        ? `<h4>Rows needing attention</h4><ul class="import-errors">${lastImportResult.errors.map(item => `<li>Row ${item.row}: ${escapeHtml(item.message)}</li>`).join('')}</ul>`
        : '<p class="sub">No row errors.</p>'}`
    : '<div class="empty-state">Import results and row-specific validation errors will appear here.</div>';
  setScreenHtml('Imports', 'Upload a CSV of bookings. Rows are validated independently; existing confirmation codes are reported as duplicates.', `
    <section class="panel import-panel">
      <h3>Import bookings from CSV</h3>
      <p class="sub">Required columns: Channel, Listing, Guest, Check-in, Check-out, and Payout. Listing can be its exact name or ID; replace the sample listing name in the template with one from your account. Optional columns include Guests, Currency, Status, Confirmation code, and Notes.</p>
      <form class="module-form" data-form="import">
        <label class="field"><span>CSV file</span><input name="file" type="file" accept=".csv,text/csv" required></label>
        <div class="form-actions">
          <button class="btn primary" type="submit">Validate and import</button>
          <button class="btn" type="button" data-module-action="download-template">Download CSV template</button>
        </div>
      </form>
    </section>
    <section class="panel" id="importResult" aria-live="polite">
      ${importSummary}
    </section>`);
}

function currencyCards(totals: Array<{ currency: string; payout: number }>): string {
  if (!totals.length) return '<div class="empty-state">No booking payouts recorded yet.</div>';
  return `<div class="metric-grid">${totals.map(item => `<article class="metric-card">
    <span class="metric-label">${escapeHtml(item.currency)} total payout</span>
    <strong>${escapeHtml(currency(item.payout, item.currency))}</strong>
  </article>`).join('')}</div>`;
}

function channelAnalytics(data: Analytics): string {
  if (!data.channels.length) return '<div class="empty-state">Channel totals will appear after bookings are added.</div>';
  return `<div class="data-list">${data.channels.map(item => `<div class="data-row">
    <div><span class="chip ${item.platform === 'airbnb' ? 'abnb' : 'bkg'}">${item.platform === 'airbnb' ? 'Airbnb' : 'Booking.com'}</span>
      <span class="sub">${item.bookings} bookings · ${escapeHtml(item.currency)}</span></div>
    <strong>${escapeHtml(currency(item.payout, item.currency))}</strong>
  </div>`).join('')}</div>`;
}

function renderAnalyticsTables(data: Analytics): string {
  const monthlyRows = data.monthly.length ? data.monthly.map(item => `<tr>
    <td>${escapeHtml(item.month)}</td><td>${escapeHtml(item.currency)}</td><td class="num">${item.bookings}</td><td class="num">${escapeHtml(currency(item.payout, item.currency))}</td>
  </tr>`).join('') : '<tr><td colspan="4"><div class="empty-state">No monthly activity yet.</div></td></tr>';
  const listingRows = data.listings.length ? data.listings.map(item => `<tr>
    <td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.currency)}</td><td class="num">${item.bookings}</td><td class="num">${escapeHtml(currency(item.payout, item.currency))}</td>
  </tr>`).join('') : '<tr><td colspan="4"><div class="empty-state">No listing activity yet.</div></td></tr>';
  return `<div class="screen-grid">
    <section class="panel"><div class="ph"><h3>Monthly performance</h3><span class="sub">By check-in month · up to 48 groups</span></div>
      <div class="tbl-wrap"><table class="module-table"><thead><tr><th>Month</th><th>Currency</th><th class="num">Bookings</th><th class="num">Payout</th></tr></thead><tbody>${monthlyRows}</tbody></table></div>
    </section>
    <section class="panel"><div class="ph"><h3>By listing</h3></div>
      <div class="tbl-wrap"><table class="module-table"><thead><tr><th>Listing</th><th>Currency</th><th class="num">Bookings</th><th class="num">Payout</th></tr></thead><tbody>${listingRows}</tbody></table></div>
    </section>
  </div>`;
}

function renderTax(tax: TaxEstimate): string {
  const rows = tax.currencies.length ? tax.currencies.map(item => `<tr>
    <td>${escapeHtml(item.currency)}</td>
    <td class="num">${escapeHtml(currency(item.income, item.currency))}</td>
    <td class="num">${escapeHtml(currency(item.expenses, item.currency))}</td>
    <td class="num">${escapeHtml(currency(item.taxableIncome, item.currency))}</td>
    <td class="num">${escapeHtml(currency(item.taxPaid, item.currency))}</td>
    <td class="num">${escapeHtml(currency(item.estimatedTax, item.currency))}</td>
  </tr>`).join('') : '<tr><td colspan="6"><div class="empty-state">No tax data recorded for this year.</div></td></tr>';
  return `<section class="panel tax-panel">
    <div class="ph"><div><h3>Tax estimate · ${tax.year}</h3><span class="sub">Estimate uses the configured ${tax.taxRate}% rate and is not tax advice.</span></div>
      <button class="btn sm" type="button" data-module-action="export-tax" data-year="${tax.year}">Download tax summary CSV</button>
    </div>
    <div class="tbl-wrap"><table class="module-table"><thead><tr><th>Currency</th><th class="num">Income</th><th class="num">Expenses</th><th class="num">Taxable</th><th class="num">Tax paid</th><th class="num">Est. tax</th></tr></thead><tbody>${rows}</tbody></table></div>
  </section>`;
}

async function renderAnalytics(year = new Date().getFullYear()): Promise<void> {
  const [analytics, tax] = await Promise.all([api.analytics(), api.taxEstimate(year)]);
  const payoutMarkup = currencyCards(analytics.summary.payoutByCurrency);
  const channelMarkup = channelAnalytics(analytics);
  setScreenHtml('Analytics', 'A read-only view of booking and payout totals, separated by currency.', `
    <section class="metric-grid">
      <article class="metric-card"><span class="metric-label">Bookings</span><strong>${analytics.summary.bookings}</strong></article>
      <article class="metric-card"><span class="metric-label">Stays in house today</span><strong>${analytics.summary.staysNow}</strong></article>
      ${analytics.summary.payout === null ? '' : `<article class="metric-card"><span class="metric-label">Total payout</span><strong>${escapeHtml(currency(analytics.summary.payout, analytics.summary.payoutByCurrency[0]?.currency || 'INR'))}</strong></article>`}
    </section>
    <div class="screen-grid">
      <section class="panel"><div class="ph"><h3>Payout by currency</h3></div>${payoutMarkup}</section>
      <section class="panel"><div class="ph"><h3>By channel</h3></div>${channelMarkup}</section>
    </div>
    ${renderAnalyticsTables(analytics)}
    <section class="panel">
      <div class="ph"><div><h3>Tax estimate</h3><span class="sub">Calendar-year estimate from booking and ledger data.</span></div></div>
      <form class="inline-form" data-form="tax-year">
        <label class="field"><span>Year</span><input name="year" type="number" min="1900" max="2100" step="1" value="${year}" required></label>
        <button class="btn" type="submit">Update estimate</button>
      </form>
      <div id="taxEstimate">${renderTax(tax)}</div>
    </section>`);
}

function linkHost(value: string): string {
  try { return new URL(value).hostname; }
  catch { return 'Feed URL unavailable'; }
}

function renderLinkRows(links: ChannelLink[], listings: Listing[], staleHours: number): string {
  if (!links.length) return '<div class="empty-state">No calendar feeds connected yet.</div>';
  return `<div class="data-list">${links.map(link => {
    const listing = listings.find(item => item.id === link.listingId);
    const stale = link.enabled && (!link.lastSyncedAt || Date.now() - new Date(link.lastSyncedAt).getTime() > staleHours * 3600000);
    return `<article class="connection-row">
      <div class="connection-main">
        <div><b>${escapeHtml(listing?.name || 'Unknown listing')}</b> <span class="chip ${link.platform === 'airbnb' ? 'abnb' : 'bkg'}">${link.platform === 'airbnb' ? 'Airbnb' : 'Booking.com'}</span></div>
        <span class="sub">${escapeHtml(linkHost(link.feedUrl))} · ${link.enabled ? 'Enabled' : 'Disabled'} · Last sync ${escapeHtml(dateLabel(link.lastSyncedAt))}</span>
        ${link.lastSyncError ? `<span class="screen-error">${escapeHtml(link.lastSyncError)}</span>` : stale ? '<span class="screen-warn">Sync is due</span>' : ''}
      </div>
      <div class="actions">
        ${link.enabled ? `<button class="btn sm" type="button" data-module-action="sync-channel" data-id="${escapeHtml(link.id)}">Sync now</button>` : ''}
        <button class="btn sm danger" type="button" data-module-action="delete-channel" data-id="${escapeHtml(link.id)}">Remove</button>
      </div>
    </article>`;
  }).join('')}</div>`;
}

function renderExportRows(exports: CalendarExport[], listings: Listing[]): string {
  if (!exports.length) return '<div class="empty-state">No calendar exports created yet.</div>';
  return `<div class="data-list">${exports.map(item => `<article class="connection-row">
    <div class="connection-main"><b>${escapeHtml(item.listingName || listings.find(listing => listing.id === item.listingId)?.name || 'Listing')}</b>
      <span class="sub">Created ${escapeHtml(dateLabel(item.createdAt))}</span>
      <span class="chip ${item.revokedAt ? 'cancelled' : 'confirmed'}">${item.revokedAt ? 'Revoked' : 'Active'}</span>
    </div>
    ${item.revokedAt ? '' : `<button class="btn sm danger" type="button" data-module-action="revoke-export" data-id="${escapeHtml(item.id)}">Revoke</button>`}
  </article>`).join('')}</div>`;
}

async function renderSync(): Promise<void> {
  const [statuses, links, exports, listings] = await Promise.all([
    api.syncStatus(),
    api.channelLinks(),
    api.calendarExports(),
    api.listings()
  ]);
  const statusById = new Map(statuses.links.map(link => [link.id, link]));
  const mergedLinks = links.map(link => ({ ...link, ...statusById.get(link.id), feedUrl: link.feedUrl }));
  const listingOptions = listings.map(listing => `<option value="${escapeHtml(listing.id)}">${escapeHtml(listing.name)}</option>`).join('');
  setScreenHtml('Sync', 'Manage external iCalendar feeds and create private calendar URLs for other services.', `
    ${freshCalendarUrl ? `<section class="panel fresh-secret" role="status">
      <h3>Copy this new calendar URL now</h3><p class="sub">The private URL is shown only once by the server. Anyone with the URL can view availability dates.</p>
      <div class="copy-row"><input id="freshCalendarUrl" value="${escapeHtml(new URL(freshCalendarUrl, location.origin).href)}" readonly aria-label="New private calendar URL">
        <button class="btn" type="button" data-module-action="copy-calendar-url">Copy URL</button>
      </div>
    </section>` : ''}
    <section class="panel">
      <div class="ph"><div><h3>External feeds</h3><span class="sub">Feeds are fetched by the server over HTTPS; private and local network addresses are rejected.</span></div>
        <button class="btn primary" type="button" data-module-action="sync-all">Sync all</button>
      </div>
      ${renderLinkRows(mergedLinks, listings, statuses.stalenessHours)}
    </section>
    <section class="panel">
      <div class="ph"><div><h3>Connect an external calendar</h3><span class="sub">Import events into the selected listing.</span></div></div>
      <form class="module-form" data-form="channel-link">
        <div class="screen-form-grid">
          <label class="field"><span>Listing</span><select name="listingId" required>${listingOptions || '<option value="">Add a listing first</option>'}</select></label>
          <label class="field"><span>Channel</span><select name="platform"><option value="airbnb">Airbnb</option><option value="booking">Booking.com</option></select></label>
          <label class="field screen-wide"><span>iCalendar feed URL</span><input name="feedUrl" type="url" placeholder="https://…" maxlength="2048" required></label>
        </div>
        <div class="form-actions"><button class="btn primary" type="submit" ${listings.length ? '' : 'disabled'}>Connect and import</button></div>
      </form>
    </section>
    <section class="panel">
      <div class="ph"><div><h3>Export a Stay Ledger calendar</h3><span class="sub">Share a private URL with an external booking service; guest names are not included.</span></div></div>
      <form class="inline-form" data-form="calendar-export">
        <label class="field"><span>Listing</span><select name="listingId" required>${listingOptions || '<option value="">Add a listing first</option>'}</select></label>
        <label class="field"><span>Destination channel</span><select name="platform"><option value="booking">Booking.com</option><option value="airbnb">Airbnb</option></select></label>
        <button class="btn primary" type="submit" ${listings.length ? '' : 'disabled'}>Create private URL</button>
      </form>
      ${renderExportRows(exports, listings)}
    </section>`, `<span class="sub">Sync runs every 30 minutes on the hosted schedule.</span>`);
}

function auditDetail(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const text = JSON.stringify(value, null, 2);
  return escapeHtml(text.length > 5000 ? `${text.slice(0, 5000)}\n… truncated` : text);
}

function renderAuditEvents(events: AuditEvent[]): string {
  if (!events.length) return '<div class="empty-state">No audit events have been recorded yet.</div>';
  return events.map(event => `<details class="audit-event">
    <summary><span class="audit-action">${escapeHtml(event.action)}</span>
      <span>${escapeHtml(event.entity)} · ${escapeHtml(event.entityId)}</span>
      <time datetime="${escapeHtml(event.createdAt)}">${escapeHtml(dateLabel(event.createdAt))}</time>
    </summary>
    <div class="audit-data">
      <div><h4>Before</h4><pre>${auditDetail(event.before)}</pre></div>
      <div><h4>After</h4><pre>${auditDetail(event.after)}</pre></div>
      <p class="mono">SHA-256: ${escapeHtml(event.hash)}</p>
    </div>
  </details>`).join('');
}

async function renderAudit(): Promise<void> {
  const [events, verification] = await Promise.all([api.audit(), api.verifyAudit()]);
  setScreenHtml('Audit', 'Review the account activity log and verify the integrity of its hash chain.', `
    <section class="panel">
      <div class="ph"><div><h3>Integrity check</h3><span class="sub">${verification.rowsChecked} audit records checked</span></div>
        <span class="chip ${verification.valid ? 'confirmed' : 'clash'}">${verification.valid ? 'Chain verified' : 'Integrity issue found'}</span>
      </div>
      ${verification.valid ? '<p class="sub">Each recorded event links to the hash of the previous event.</p>' : `<p class="screen-error">The chain first differs at record ${escapeHtml(verification.firstBreak)}.</p>`}
    </section>
    <section class="panel">
      <div class="ph"><h3>Recent events</h3><span class="sub">${events.length} shown · newest first</span></div>
      ${renderAuditEvents(events)}
    </section>`, '<button class="btn" type="button" data-module-action="verify-audit">Verify again</button>');
}

async function renderSettings(): Promise<void> {
  const [settings, session] = await Promise.all([api.settings(), api.session()]);
  const savedTheme = localStorage.getItem('stayledger-theme') || 'system';
  setScreenHtml('Settings', 'Manage display defaults, tax estimation, and this browser’s appearance.', `
    <section class="panel">
      <h3>Account</h3>
      <dl class="settings-list"><div><dt>Signed in as</dt><dd>${escapeHtml(session.user?.email || 'Unknown user')}</dd></div>
        <div><dt>Last updated</dt><dd>${escapeHtml(dateLabel(settings.updatedAt))}</dd></div></dl>
    </section>
    <section class="panel">
      <h3>Regional and tax defaults</h3>
      <form class="module-form" data-form="settings">
        <div class="screen-form-grid">
          <label class="field"><span>Display currency</span><select name="currency">
            ${['INR', 'USD', 'EUR', 'GBP', 'AED'].map(code => `<option value="${code}"${settings.currency === code ? ' selected' : ''}>${code}</option>`).join('')}
          </select></label>
          <label class="field"><span>Time zone</span><input name="timezone" value="${escapeHtml(settings.timezone)}" maxlength="80" required></label>
          <label class="field"><span>Estimated tax rate (%)</span><input name="taxRate" type="number" min="0" max="100" step="0.01" value="${settings.taxRate}" required></label>
        </div>
        <p class="sub">Currency controls display defaults. Stored booking and ledger amounts keep their own currency.</p>
        <div class="form-actions"><button class="btn primary" type="submit">Save settings</button></div>
      </form>
    </section>
    <section class="panel">
      <h3>Appearance</h3>
      <label class="field theme-field"><span>Theme on this device</span><select id="themeSelect">
        <option value="system"${savedTheme === 'system' ? ' selected' : ''}>Use system preference</option>
        <option value="light"${savedTheme === 'light' ? ' selected' : ''}>Light</option>
        <option value="dark"${savedTheme === 'dark' ? ' selected' : ''}>Dark</option>
      </select></label>
      <p class="sub">This preference is stored in this browser only.</p>
    </section>`);
}

function downloadTemplate(): void {
  const csv = 'Channel,Listing,Guest,Guests,Check-in,Check-out,Payout,Currency,Status,Confirmation code,Notes\r\n' +
    'Airbnb,Hillside Studio,Example Guest,2,2026-12-10,2026-12-12,12500,INR,Confirmed,ABC123,Optional note\r\n';
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'stay-ledger-import-template.csv';
  link.click();
  URL.revokeObjectURL(url);
}

async function downloadTaxSummary(year: number): Promise<void> {
  const tax = await api.taxEstimate(year);
  const quote = (value: string | number): string => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = [
    ['Year', 'Currency', 'Income', 'Expenses', 'Taxable income', 'Tax paid', 'Estimated tax'],
    ...tax.currencies.map(item => [
      tax.year,
      item.currency,
      item.income,
      item.expenses,
      item.taxableIncome,
      item.taxPaid,
      item.estimatedTax
    ])
  ];
  const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(quote).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `stay-ledger-tax-summary-${year}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function parseForm(form: HTMLFormElement): FormData {
  if (!form.reportValidity()) throw new Error('Please complete the required fields.');
  return new FormData(form);
}

async function handleSubmit(form: HTMLFormElement): Promise<void> {
  const kind = form.dataset.form;
  const data = parseForm(form);
  const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  try {
    if (kind === 'ledger') {
      await api.createLedgerEntry({
        type: String(data.get('type')) as 'income' | 'expense' | 'tax' | 'adjustment',
        description: String(data.get('description')).trim(),
        amount: Number(data.get('amount')),
        currency: String(data.get('currency')).trim().toUpperCase(),
        occurredOn: String(data.get('occurredOn')),
        bookingId: String(data.get('bookingId') || '') || null
      });
      notify('Ledger entry added.');
      await renderLedger();
      emitDataChanged();
      return;
    }
    if (kind === 'ledger-filter') {
      await renderLedger(String(data.get('from') || ''), String(data.get('to') || ''));
      return;
    }
    if (kind === 'ledger-reverse') {
      const entryId = form.dataset.entryId;
      if (!entryId) throw new Error('Ledger entry is missing.');
      await api.reverseLedgerEntry(entryId, String(data.get('memo')).trim());
      notify('Reversal entry added.');
      await renderLedger();
      emitDataChanged();
      return;
    }
    if (kind === 'import') {
      const file = data.get('file');
      if (!(file instanceof File)) throw new Error('Choose a CSV file first.');
      const result = await api.importCsv(await file.text());
      lastImportResult = result;
      notify(`Imported ${result.imported} booking${result.imported === 1 ? '' : 's'}.`);
      emitDataChanged();
      return;
    }
    if (kind === 'tax-year') {
      await renderAnalytics(Number(data.get('year')));
      return;
    }
    if (kind === 'channel-link') {
      const link = await api.createChannelLink({
        listingId: String(data.get('listingId')),
        platform: String(data.get('platform')) as 'airbnb' | 'booking',
        feedUrl: String(data.get('feedUrl')).trim(),
        enabled: true
      });
      try {
        const result = await api.syncChannel(link.id);
        notify(`Calendar connected; ${result.imported} booking${result.imported === 1 ? '' : 's'} imported.`);
      } catch (error) {
        notify(`Calendar saved, but initial sync failed: ${error instanceof Error ? error.message : 'check the feed and retry.'}`);
      }
      freshCalendarUrl = '';
      await renderSync();
      emitDataChanged();
      return;
    }
    if (kind === 'calendar-export') {
      const result = await api.createCalendarExport(
        String(data.get('listingId')),
        String(data.get('platform')) as 'airbnb' | 'booking'
      );
      freshCalendarUrl = result.export.url;
      notify('Private calendar URL created.');
      await renderSync();
      return;
    }
    if (kind === 'settings') {
      const timezone = String(data.get('timezone')).trim();
      try { new Intl.DateTimeFormat('en', { timeZone: timezone }); }
      catch { throw new Error('Enter a valid IANA time zone, such as Asia/Kolkata or America/New_York.'); }
      await api.updateSettings({
        currency: String(data.get('currency')),
        timezone,
        taxRate: Number(data.get('taxRate'))
      });
      notify('Settings saved.');
      await renderSettings();
      emitDataChanged();
    }
  } finally {
    if (submitButton && submitButton.isConnected) submitButton.disabled = false;
  }
}

async function handleAction(button: HTMLButtonElement): Promise<void> {
  const action = button.dataset.moduleAction;
  const id = button.dataset.id;
  if (action === 'retry') return showScreen(activeScreen);
  if (action === 'clear-ledger-filter') return renderLedger();
  if (action === 'download-template') return downloadTemplate();
  if (action === 'show-reversal' && id) {
    const form = moduleScreen.querySelector<HTMLFormElement>(`form[data-form="ledger-reverse"][data-entry-id="${CSS.escape(id)}"]`);
    if (form) {
      form.hidden = false;
      form.querySelector<HTMLInputElement>('input[name="memo"]')?.focus();
    }
    return;
  }
  if (action === 'cancel-reversal') {
    const form = button.closest<HTMLFormElement>('form[data-form="ledger-reverse"]');
    if (form) form.hidden = true;
    return;
  }
  if (action === 'export-tax') {
    await downloadTaxSummary(Number(button.dataset.year));
    return;
  }
  if (action === 'verify-audit') {
    const verification = await api.verifyAudit();
    notify(verification.valid ? `Verified ${verification.rowsChecked} audit records.` : `Integrity issue at record ${verification.firstBreak}.`);
    return renderAudit();
  }
  if (action === 'sync-all') {
    button.disabled = true;
    try {
      const result = await api.syncAll();
      notify(`Sync complete: ${result.imported} imported, ${result.failed} failed.`);
      await renderSync();
      emitDataChanged();
    } finally { button.disabled = false; }
    return;
  }
  if (action === 'sync-channel' && id) {
    button.disabled = true;
    try {
      const result = await api.syncChannel(id);
      notify(`${result.imported} booking${result.imported === 1 ? '' : 's'} imported.`);
      await renderSync();
      emitDataChanged();
    } finally { button.disabled = false; }
    return;
  }
  if (action === 'delete-channel' && id && window.confirm('Remove this calendar feed? Imported bookings will remain.')) {
    await api.deleteChannelLink(id);
    notify('Calendar feed removed.');
    await renderSync();
    return;
  }
  if (action === 'revoke-export' && id && window.confirm('Revoke this private calendar URL? Existing subscribers will no longer be able to fetch it.')) {
    await api.deleteCalendarExport(id);
    notify('Calendar URL revoked.');
    await renderSync();
    return;
  }
  if (action === 'copy-calendar-url') {
    const input = moduleScreen.querySelector<HTMLInputElement>('#freshCalendarUrl');
    if (!input) return;
    await navigator.clipboard.writeText(input.value);
    notify('Calendar URL copied.');
  }
}

navigation.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-screen]');
  const screen = button?.dataset.screen as ScreenKey | undefined;
  if (screen) void showScreen(screen);
});

moduleScreen.addEventListener('submit', event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  void handleSubmit(form).catch(error => notify(error instanceof Error ? error.message : 'Action failed.'));
});

moduleScreen.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-module-action]');
  if (button) void handleAction(button).catch(error => notify(error instanceof Error ? error.message : 'Action failed.'));
});

moduleScreen.addEventListener('change', event => {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement) || target.id !== 'themeSelect') return;
  const theme = target.value;
  if (theme === 'system') {
    localStorage.removeItem('stayledger-theme');
    document.documentElement.removeAttribute('data-theme');
  } else {
    localStorage.setItem('stayledger-theme', theme);
    document.documentElement.dataset.theme = theme;
  }
});

window.addEventListener('stayledger:data-changed', () => {
  if (activeScreen !== 'dashboard') void showScreen(activeScreen);
});

const initialTheme = localStorage.getItem('stayledger-theme');
if (initialTheme === 'light' || initialTheme === 'dark') document.documentElement.dataset.theme = initialTheme;
