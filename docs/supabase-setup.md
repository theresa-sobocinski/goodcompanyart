# Direct Supabase setup (independent of Stripe)

This setup uses your own Supabase account, Dashboard and PostgreSQL connection.
It does not provision anything through Stripe, run artwork generation, take a
payment, or submit fulfillment. **No hosted live database has been inspected,
and no project has been created:** credentials are not available, Dashboard
sign-in is currently blocked, and neither the Supabase CLI nor Docker is
installed. `psql` is available. The instructions below are actions for the user,
not claims that those actions have already happened.

## 1. Create a separate development project in the browser

1. Open <https://supabase.com/dashboard> and sign in yourself. If authentication
   remains blocked, resolve that with Supabase before proceeding.
2. Choose an organization, then **New project**. Select the Free plan if available
   for your organization and within its limits; free availability is not guaranteed.
3. Name the project `goodcompanyart-development`, choose a region, and enter a
   strong database password **directly into the browser**. Save it in your password
   manager. Never send passwords, keys or tokens to chat.
4. Wait for the project to become ready. Record the project reference privately.
5. Keep production in a different project. Do not copy the production connection
   or server keys into a development environment. A project name alone does not
   establish which environment its database belongs to.

For an **existing hosted project**, do not reset, push migrations, run the seed,
or paste migration files into SQL Editor yet. Complete the inspection below first.

## 2. Configure server secrets in the editor

Open the repository's existing local environment file, or create one locally in
your editor. The scripts load the root `.env` by default; `DOTENV_CONFIG_PATH`
can select a different private file. Existing process environment values take
precedence. Neither script writes, replaces, or prints environment-file contents.
Keep the private file untracked; verify your ignore rules before saving it.
Use separate files and deployment secret stores for development and production.

Enter values directly in the editor, not shell command arguments or chat:

| Variable | Meaning |
| --- | --- |
| `APP_ENV` | Explicitly `development` or `production` |
| `SUPABASE_ENV` | Same value as `APP_ENV` |
| `SUPABASE_URL` | Project URL from Dashboard → project settings / API |
| `SUPABASE_SECRET_KEY` | Server-only secret API key, from API Keys |
| `SUPABASE_SERVICE_ROLE_KEY` | Legacy server-only service-role key, alternative to the secret key |
| `SUPABASE_PROJECT_REF` | Reference of the intended project; mandatory for pooler connections |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Production reference if known; mandatory for production setup and rejects development pointing to that project |

Use one server-key alternative. Never give a server secret a `NEXT_PUBLIC_`
prefix. Browser authentication, if needed, uses the project's public URL and
anon key through the existing application's public configuration, not its server
secret. Keep generation disabled (`GENERATION_ENABLED=false`), live payments
disabled (`STRIPE_ALLOW_LIVE_PAYMENTS=false`) and live production fulfillment
disabled (`PRODUCTION_FULFILLMENT_ENABLED=false`) during setup. The configuration
check reports permission booleans; it never exercises those integrations.

Choose **one** database connection method from Dashboard → **Connect**:

- **PG environment:** `PGHOST`, `PGUSER`, `PGDATABASE`, `PGPORT`, `PGPASSWORD`.
  A direct connection uses the Dashboard's `db.<project-ref>.supabase.co` host,
  normally user/database `postgres` and port `5432`. Direct hosts may require IPv6.
- **Session pooler:** use the Connect dialog's session host, port `5432`, database
  `postgres`, and user `postgres.<project-ref>`. Also set `SUPABASE_PROJECT_REF`.
  The script accepts Supabase `aws-…pooler.supabase.com` hosts only with that
  matching declaration and user. Transaction poolers on `6543` are rejected.
- **`PGSERVICE`:** select a private service section in `~/.pg_service.conf`, or set
  `PGSERVICEFILE` to its private location. The script resolves service settings
  before connecting, so service settings cannot hide a different host. Supported
  fields are `host`, `port`, `user`, `dbname`, `password`, `sslmode`, `sslrootcert`,
  `sslcert`, `sslkey`, `connect_timeout`. Other fields and duplicate fields fail
  closed. Service settings take precedence over corresponding PG environment
  settings. System-wide service-file discovery is deliberately not used.
- **`SUPABASE_DB_URL`:** paste the PostgreSQL URI privately into the editor.
  Percent-encode special characters in its username/password. Do not combine it
  with PG host/user/database/port/password or service settings. Only the `sslmode`
  URI query parameter is accepted. It is decoded into child-process PG environment
  variables, never passed as a process argument.

`PGSSLMODE` defaults to `verify-full`; install the appropriate CA certificate and
set `PGSSLROOTCERT` if needed. `verify-ca` or explicitly selected `require` are
accepted, but `require` encrypts without full hostname verification; prefer
`verify-full`. `PGHOSTADDR` and `PGOPTIONS` are refused. Use a plain database name,
not a libpq connection string. The script uses `psql -w` (no password prompts),
so supply the password privately via environment, the selected service, or your
existing private libpq password file. Do not put a URL/password/token in command
arguments, shell history, screenshots or logs.

## 3. Inspect before changing anything

Run from the repository root:

```sh
npm run setup:supabase -- --environment development
```

This is **inspect-only by default**. It verifies the API project's hostname against
the direct database host, or the declared pooler project, then uses read-only
PostgreSQL transactions to inspect public schema object/column/index/policy/RLS
counts and list applied versions from `supabase_migrations.schema_migrations`.
It does not create that schema or table in inspection mode. Only counts, known
filenames, numeric versions and statuses are logged, never keys or connection URLs.
No raw psql stdout/stderr or exception details are echoed on failure.

- Empty public schema with no ledger: a fresh project can proceed to apply.
- Existing non-extension public tables/views/sequences/functions with no ledger
  (or an empty ledger): **stop and manually establish a baseline**.
- Existing ledger: versions/names must form the exact ordered prefix of the local
  migrations, with matching SHA256 checksums. Unknown versions, gaps, missing
  checksums or changed applied files stop both inspection planning and apply.
- Supabase-managed auth/storage objects and extension-owned public objects alone
  do not constitute an application baseline.

### Existing schema / manual baseline

Back up the existing database first, including independently managed Storage
files. In your own SQL Editor or private DBA workflow, inspect actual tables,
columns, constraints, policies, functions, triggers and catalog data against each
historical migration. A count or matching table name is **not** proof a migration
was applied. Determine the exact verified migration prefix; resolve partial or
divergent schema manually, ideally on a development copy first.

The standard ledger uses `version`, `name` (filename without numeric prefix or
`.sql`) and `statements`. This script adds a `sha256` text column when applying.
If using an existing CLI ledger, a DBA must add/backfill that column only after
verifying the exact historical SQL bytes. If no ledger exists, the DBA must
establish the standard ledger and verified prefix themselves. Use SHA256 of the
**entire original migration file bytes**, including comments and line endings;
never claim a historical file hash based solely on current schema similarity.
Retain original names/versions/statements. Do not invent hashes, mark unapplied
migrations applied, or use `migration repair` merely to bypass the guard. No
automatic baseline or repair option is provided.

## 4. Apply only after inspection and review

For a fresh development project or a verified existing baseline:

```sh
npm run setup:supabase -- --environment development --apply
npm run check:configuration
```

`--apply` is required for every write. Each pending file runs through **psql stdin**
in its own transaction, with an advisory lock and a locked recheck of the ledger.
The migration SQL and its version/name/original statements/SHA256 tracking record
commit together. The existing foundation `BEGIN`/`COMMIT` wrapper is replaced by
this outer transaction, leaving PL/pgSQL function bodies intact. Failure rolls back
that file; earlier committed migrations remain recorded. Retry inspects again and
does not replay completed files. Do not run competing migration tools concurrently.
Migration files are trusted repository code: review them before authorizing apply.

No seed runs through the hosted setup script. The migrations themselves create
the application schema, private `pet-photos`/`artworks` buckets and initial catalogs.
The separate seed is for intentional local CLI resets, not a repair mechanism.

For production, first use a separate private production environment file/store,
set both environment labels to `production` and declare its matching
`SUPABASE_PRODUCTION_PROJECT_REF`. Inspect, back up and review before applying:

```sh
npm run setup:supabase -- --environment production
npm run setup:supabase -- --environment production --apply --confirm-production
```

There is no production default. A mismatched `VERCEL_ENV` is also refused.
The declarations express user intent; scripts cannot discover an organization's
business designation for a project that has been deliberately mislabelled.

## 5. Configuration checks without side effects

`npm run check:configuration` prints allowlisted variable **names** and
configured/missing statuses, integration booleans, environment validity, bucket
privacy statuses, and migration verification status. It never prints values,
project URLs, database passwords, client error objects or remote bucket contents.
With a valid server client it performs `listBuckets()` and requires both expected
buckets to exist and be private. With database credentials it uses read-only psql
ledger inspection/checksums. With a client but no database credentials it attempts
a read of the migration ledger through PostgREST; that schema is normally not
exposed, so `unavailable-or-unverified` is expected. **Do not expose the migration
schema or add a privileged public RPC** to make this check pass; supply the private
database connection instead. An absent ledger, pending migrations, unavailable
connection or unsafe/missing bucket yields a nonzero exit status.

These checks are not end-to-end smoke tests or production authorization. They
make no generation, Stripe payment or supplier fulfillment requests.

## Optional Supabase CLI workflow (commands are not executed by this task)

The checked-in CLI config has development project ID, localhost port `4242` auth
redirects, migrations enabled and the local seed configured. It contains no hosted
project credentials. `npx` can run the official CLI without a global installation:

```sh
npx supabase --version
npx supabase login
npx supabase link --project-ref YOUR_DEVELOPMENT_PROJECT_REF
npx supabase migration list --linked
```

Enter any password or login token directly into the browser or interactive
terminal when prompted, never into chat or `--password`/`--token`/`--db-url`
arguments. Treat CLI output as private: unlike these scripts it may display
project references or connection details. Linking does not inspect your actual
application schema or establish a safe baseline. Run the inspect-first script
before any hosted migration, including CLI dry runs. `npx supabase db push
--linked --dry-run` is a reviewed optional CLI plan, **not the preferred apply
path**: hosted applies should use the script above for atomic checksums. CLI
push does not populate this script's SHA256 ledger, so switching tools requires
the manual verification/backfill process described above.

For disposable **local** development only, install/start Docker yourself first:

```sh
npx supabase start
npx supabase db reset --local
```

Local reset destroys local data and runs migrations plus seed. Never use a linked
or hosted reset. The setup script intentionally targets hosted projects and rejects
localhost; local CLI reset does not populate its checksum ledger. Neither CLI nor
Docker installation, login, linking, reset or provisioning was performed here.