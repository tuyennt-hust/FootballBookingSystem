# FootballBookingSystem

[![CI](https://github.com/tuyennt-hust/FootballBookingSystem/actions/workflows/ci.yml/badge.svg)](https://github.com/tuyennt-hust/FootballBookingSystem/actions/workflows/ci.yml)

A role-based football pitch booking and management platform built with **Node.js, Express, EJS, and PostgreSQL**.

The project covers the complete booking flow for customers, pitch owners, and administrators: pitch discovery, availability checking, booking, services, invoicing, payment simulation, owner operations, and system-wide administration.

> Current application version: see [package.json](package.json) or run `npm pkg get version`.
> Local checks: `npm run check`

## Highlights

- Role-based experience for **Customer / Pitch Owner / Admin**.
- PostgreSQL functions and triggers are used for core booking and billing rules.
- Layered backend architecture: `Route -> Middleware -> Controller -> Service -> Repository -> PostgreSQL`.
- Session authentication stored in PostgreSQL.
- Password hashing with bcrypt.
- CSRF protection and security headers.
- Responsive server-rendered UI with EJS.
- Pitch image upload support.
- Automated project audit, structure verification, unit tests, and database smoke checks.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/01-home.png" alt="FootballBookingSystem home page">
    </td>
    <td width="50%">
      <img src="docs/screenshots/03-pitch-detail.png" alt="Pitch detail and availability">
    </td>
  </tr>
  <tr>
    <td align="center"><strong>Home & pitch discovery</strong></td>
    <td align="center"><strong>Pitch detail & availability</strong></td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/06-owner-dashboard.png" alt="Pitch owner dashboard">
    </td>
    <td width="50%">
      <img src="docs/screenshots/07-admin-dashboard.png" alt="Administrator dashboard">
    </td>
  </tr>
  <tr>
    <td align="center"><strong>Pitch Owner dashboard</strong></td>
    <td align="center"><strong>Administrator dashboard</strong></td>
  </tr>
</table>

Additional screens for pitch listing, booking preparation, and customer booking history are available in [`docs/screenshots/`](docs/screenshots/).

## Product Roles

### Customer

- Register, sign in, and manage an account.
- Search pitches by keyword, area, pitch type, and price.
- View pitch details and available time slots.
- Create and cancel eligible bookings.
- Track booking history and booking status.
- Add optional services to a confirmed booking.
- View invoices and complete simulated payments.

### Pitch Owner

- View an operational dashboard.
- Create and update owned pitches.
- Upload pitch cover images.
- Change pitch operating status.
- Review bookings belonging to owned pitches.
- Confirm pending bookings.
- Track paid revenue and upcoming activity.

### Administrator

- View platform-level operational metrics.
- Search, lock, and unlock accounts.
- Manage service areas.
- Monitor pitches, bookings, and invoices.
- Review customer, revenue, service, and cancellation statistics.

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js |
| Web framework | Express.js |
| Server-side UI | EJS + HTML/CSS/JavaScript |
| Database | PostgreSQL |
| Database client | `pg` |
| Authentication | `express-session` + `connect-pg-simple` |
| Password hashing | `bcryptjs` |
| File upload | Multer 2.x |
| Development | Nodemon |
| Testing | Node.js built-in test runner |

## Architecture

The application follows a layered architecture so HTTP concerns, business rules, and SQL access stay separated.

```text
Browser
  |
  v
Routes
  |
  v
Middleware
  |
  v
Controllers
  |
  v
Services
  |
  v
Repositories
  |
  v
PostgreSQL
```

![System architecture](diagrams/Architecture.png)

More diagrams are available in [`diagrams/`](diagrams/), including the ERD, use cases, and booking sequence.

## Database Design

The database contains the main entities for accounts, customers, owners, areas, pitches, time slots, bookings, services, booking service details, and payments.

Core database logic includes:

- booking conflict validation;
- automatic pitch fee calculation;
- automatic invoice creation;
- service line total calculation;
- invoice total synchronization;
- booking confirmation and cancellation;
- payment status updates.

![Database ERD](diagrams/ERD.png)

See [`docs/Database.md`](docs/Database.md) for the database overview and SQL organization.

## Security

The project includes:

- bcrypt password hashing;
- PostgreSQL-backed sessions;
- CSRF tokens for state-changing forms;
- role-based authorization middleware;
- parameterized SQL access;
- Content Security Policy;
- `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` headers;
- `Cache-Control: no-store` for authenticated and sensitive pages;
- request body limits;
- production validation for database credentials and session secrets.

See [`docs/Security.md`](docs/Security.md) for details.

## Testing and Quality Checks

On pushes and pull requests to `main`, GitHub Actions runs isolated regressions on Node.js 24 with PostgreSQL 17 and 16. Each job runs a clean `npm ci`, project checks, database checks, SQL suites and HTTP tests.

Useful commands:

```bash
npm test
npm run verify
npm run audit
npm run check
npm run db:check
```

- `npm test` runs unit tests.
- `npm run verify` validates project structure, internal imports, and EJS syntax.
- `npm run audit` checks project security and architecture rules. Use `npm audit` separately for dependency vulnerabilities.
- `npm run check` runs shared checks once, then verification, project audit and unit tests. These commands need no running database.
- `npm run db:check` performs checks against the configured PostgreSQL database.

For full integration tests, run `npm run regression -- 17` or `npm run regression -- 16` with Git and Linux Docker. Append `--browser` for installed Chrome. See [tests/README.md](tests/README.md) for isolation details and [docs/TestPlan.md](docs/TestPlan.md) for the test strategy.

## Project Structure

```text
FootballBookingSystem/
├── database/
│   ├── init/                 # Schema, slots, functions, triggers and views
│   ├── examples/              # SQL examples for disposable demo copies
│   ├── fixtures/              # Demo seed and optional performance data
│   └── migrations/            # Upgrades for existing databases
├── diagrams/                 # ERD, use case, architecture, booking sequence
├── docs/                     # API, database, deployment, security, tests, user guide
├── public/
│   ├── css/
│   ├── images/
│   ├── js/
│   └── uploads/              # Runtime uploads are ignored by Git
├── scripts/                  # Verify, audit, database checks
├── src/
│   ├── config/
│   ├── controllers/
│   ├── middlewares/
│   ├── repositories/
│   ├── routes/
│   ├── services/
│   └── utils/
├── tests/
│   ├── database/
│   └── unit/
├── views/
├── .env.example
├── package.json
└── README.md
```

## Quick Demo

Use Node.js 24, npm and a running local Docker engine with Linux containers
and Compose v2 or later. From a fresh clone, run:

```sh
npm ci
npm run demo
```

Open [the local demo](http://127.0.0.1:3083/) after the ready message.
Use [Demo Accounts](#demo-accounts) to sign in as a customer (`khach01`),
pitch owner (`chusan01`) or administrator (`admin`). These are public
sample accounts. Keep the demo private and use only fictional inputs.

The launcher uses Docker directly. It creates a fresh PostgreSQL 17.12
container and temporary upload directory without a personal database or
`.env`. Press Ctrl+C to discard the session. A new run starts from the
original data. If startup fails, free port 3083, check `docker version`
and access to `postgres:17.12`, then retry. After a forced exit the
container expires after a few minutes while Docker is running. Temporary
uploads can remain in the system temp directory under the printed run ID.

Names, venues, locations and transactions are synthetic. The generated
homepage photographs illustrate fictional pitches. They do not identify
verified businesses. Search preserves Vietnamese accents. Try “Bách Khoa”.
The [production provisioning process](docs/Deployment.md) excludes demo
accounts and fixtures.

## Getting Started (manual local demo)

**Production operators:** follow [Deployment](docs/Deployment.md) instead. The local demo creates public sample accounts, including an active administrator. Keep it private. Regression uses separate disposable databases.

### Prerequisites

- Node.js 20+
- PostgreSQL 15+
- npm

### 1. Clone and install

```bash
git clone https://github.com/tuyennt-hust/FootballBookingSystem.git
cd FootballBookingSystem
npm ci
```

### 2. Configure a local environment

Copy only if the file does not already exist. Set `DB_PASSWORD` and `SESSION_SECRET` to private local values before starting Compose. Keep this environment separate from production.

Windows PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Linux/macOS:

```bash
test -e .env || cp .env.example .env
```

### 3. Choose the local demo explicitly

With Docker Compose, use a new demo-only project and a free loopback port 5432.

```bash
docker compose --profile demo up -d
npm run db:check
```

Wait for initialization before checking. Existing volumes retain data and their original database password. For manual setup and a fresh demo reset see [database/README.md](database/README.md). Never reuse a demo volume for production.

### 4. Start the application

```bash
npm run dev
```

Use `npm start` to run without the development file watcher.

Open:

```text
http://localhost:3000
http://localhost:3000/api/health
```

## Demo Accounts

The seed database includes local demo accounts:

| Role | Username | Password |
|---|---|---|
| Customer | `khach01` | `123456` |
| Pitch Owner | `chusan01` | `123456` |
| Admin | `admin` | `123456` |

These credentials are intended for **local/demo use only**.

## Main Routes

| Route | Purpose |
|---|---|
| `/` | Home page |
| `/san-bong` | Pitch discovery |
| `/dang-nhap` | Sign in |
| `/dang-ky` | Customer registration |
| `/lich-su-dat-san` | Customer booking history |
| `/chu-san` | Pitch owner dashboard |
| `/admin` | Admin dashboard |
| `/api/health` | Application/database health check |

API details are documented in [`docs/API.md`](docs/API.md).

## Documentation

- [`docs/API.md`](docs/API.md) — API reference
- [`docs/Database.md`](docs/Database.md) — database design and SQL organization
- [`docs/Deployment.md`](docs/Deployment.md) — deployment guide
- [`docs/Security.md`](docs/Security.md) — security controls
- [`docs/TestPlan.md`](docs/TestPlan.md) — testing strategy
- [`docs/UIUX.md`](docs/UIUX.md) — UI/UX design notes
- [`docs/UserGuide.md`](docs/UserGuide.md) — user workflows
- [`docs/README.md`](docs/README.md) — documentation index

## Known Limitations

- Payment is simulated inside the application; no real payment gateway is integrated yet.
- Pitch images use dedicated local storage. See [deployment guidance](docs/Deployment.md) for `PITCH_UPLOAD_DIR`, persistent mounts and recovery.
- The current UI is primarily Vietnamese.
- Email/SMS/push notifications are not implemented.

## Possible Next Improvements

- VNPay/MoMo/Stripe payment integration.
- Cloud image storage such as S3-compatible object storage.
- Booking confirmation notifications.
- Managed production deployment and continuous delivery.
- Additional integration and end-to-end tests.

## Development Status

The core booking system, owner operations, admin operations, security checks, responsive UI, and automated test suite are complete. Future work is focused on presentation assets, deployment, and optional integrations rather than core booking functionality.

