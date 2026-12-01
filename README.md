# Stay Ledger backend

Backend-only TypeScript API for Node.js 20 and Netlify Functions. No frontend is built or served here.

Start with [docs/API.md](docs/API.md) for setup, migrations, seeding, and deployment. The API contract is [docs/openapi.yaml](docs/openapi.yaml); see [docs/limitations.md](docs/limitations.md) for iCalendar and earnings-import constraints.

## Delivery milestones

1. PostgreSQL schema, ordered migration runner, seed account/data, Argon2id sessions, Zod validation, and RFC 7807 errors.
2. Account-scoped listing, channel, booking, conflict, ledger, import, analytics, tax, audit, settings, and export APIs.
3. Tokenized privacy-safe iCalendar exports, SSRF-hardened feed imports, idempotent sync, and a 30-minute Netlify scheduled function.
4. OpenAPI documentation and focused domain, CSV/iCalendar, API smoke, and SSRF tests.

```powershell
npm install
# Set DATABASE_URL and PGSSLMODE in the environment first
npm run db:migrate
npm run build
npm test
```
