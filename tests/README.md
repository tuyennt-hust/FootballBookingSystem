# Tests

## Unit tests

```powershell
npm test
```

Bộ test cuối bao phủ:

- authentication/bcrypt;
- session redirect;
- CSRF và security headers;
- date/time và pitch availability;
- booking/hủy đơn;
- owner validation và giá thuê;
- dịch vụ/payment;
- admin validation;
- customer authorization.

## Static + architecture audit

```powershell
npm run verify
npm run audit
```

Hoặc chạy gộp:

```powershell
npm run check
```

## Database final check

```powershell
npm run db:check
```

Lệnh dùng kết nối trong `.env` và chỉ đọc dữ liệu.

## Isolated regression suite

Use Node 24, npm, Git and a local Linux Docker engine with access to
the npm registry/cache and PostgreSQL images. Run from the repository root.
No local PostgreSQL server or application configuration is needed.

```powershell
npm run regression -- 17
npm run regression -- 16
npm run regression -- 17 --browser
```

The default is PostgreSQL 17.12. The compatibility job tracks the 16 image.
CI runs both without Chrome. The optional browser flag needs installed Chrome.
The pinned playwright-core dev dependency controls Chrome contexts, viewports
and screenshots without downloading a browser. The console prints an external
temporary folder with routes.json and 16 full-page PNGs. Copy results for
longer retention. External requests including hosted fonts are blocked.

The runner copies tracked project inputs and the two runner files to a new
temporary directory. Stage new fixtures for discovery. It omits local uploads
and .env, installs locked dependencies there, and supplies generated credentials
to the child process. Uploads stay inside that copy. Use a trusted checkout
and local Docker daemon. No database URL, existing container or volume is accepted.

Each invocation starts a fresh labelled container with a random loopback port,
tmpfs storage and generated role, cluster and database names. SQL goes through
docker exec by full container ID after label and image verification. The same
psql connection checks role, database and cluster before initialization.
Every suite gets a separate database initialized from `database/init/` via
`scripts/database-init.js`. Demo mode inserts
`database/fixtures/02_seed.sql` after the slots and before the functions.
A2 runs `database/fixtures/07_big_data.sql` on a separate copy. The runner
does not load `database/examples/06_queries.sql`. The suites
require a per-session marker in addition to the cluster, role and database
checks. Both missing-marker and wrong-database cases are exercised. Every suite
rolls back and the runner compares booking, invoice and service row counts.
Do not invoke suites with psql directly. These safeguards prevent accidental
targeting and assume trusted SQL. They do not protect standalone schema or
example SQL outside this runner.

The SQL suites exercise real definitions. A2 expects successful allocation
beyond KH99, protection against incompatible sequences and no rewind.
A3 expects exactly one active booking per pitch, date and slot under concurrent
writes. Cancellation releases a slot. NULL still occupies it. The edge suite
checks the fresh definitions and migration 004, plus negative catalog cases.
Production provisioning uses another isolated database. A6 checks owner
authorization, CSRF, validation and replacement. Unit tests inject interrupted
writes and check the strict 5 MiB boundary at minus one, zero and plus one byte.

Normal exit and test failures remove the temporary copy and the exact labelled
container. After a forced interruption inspect Docker for the printed football.run
label and match the full ID, image and run identifier before removing only that
container. Check the matching temporary folder manually. Never prune Docker or
delete existing volumes. Run twice to verify independent initialization.
