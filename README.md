# Clinic Hub

Management system for a small clinic: patients, appointments, visit notes, billing and staff accounts with roles. Node.js backend, [Turso](https://turso.tech) (SQLite in the cloud) for data, plain HTML/CSS/JS front end. No framework, no npm dependencies.

## What it does

- **Sign in with roles.** Three roles: `admin`, `doctor`, `reception`. The first visit asks you to create the admin account. After that, the admin adds everyone else.
- **Patients.** Search by name or phone, edit details, allergy flag shown on every patient.
- **Appointments.** Book, move, check in, cancel, mark no-show. The server refuses overlapping bookings for the same doctor or the same patient. Many users can book at the same time without clashing, because the check and the insert are one SQL statement.
- **Visit notes.** Doctors write a diagnosis and notes. Reception cannot read them. Saving a visit closes the appointment.
- **Billing.** Invoices with line items, partial payments (cash, card, transfer), balance, void (admin, only before any payment). Overpaying is refused by the database statement itself. Doctors cannot see billing.
- **Dashboard.** Appointments by status for a day, cash collected that day, outstanding balance.
- **Export.** CSV for patients, appointments, invoices and payments (admin and reception). Cells that start with `=`, `+`, `-` or `@` are prefixed so a spreadsheet will not run them as formulas.
- **Audit log.** Sign-ins, bookings, payments, voids, exports and user changes, visible to the admin.
- **Phones.** Layout switches to a bottom tab bar under 760 px. Checked at 390 x 844 with no sideways scrolling.

## Who can do what

| | admin | reception | doctor |
|---|---|---|---|
| Manage users, see audit log | yes | no | no |
| Patients: view | yes | yes | yes |
| Patients: create, edit | yes | yes | no |
| Appointments: book, move | yes | yes | no |
| Appointments: see | all | all | own only |
| Visit notes: write, read | yes | no | own appointments |
| Invoices, payments | yes | yes | no |
| Void invoice | yes | no | no |
| CSV export | yes | yes | no |

## Run it locally

Needs Node 22 or newer.

```
node server.js          # SQLite file dev.db, http://localhost:3000
npm test
```

To run locally against Turso instead, set `TURSO_URL`, `TURSO_TOKEN` and `SESSION_SECRET` before `node server.js`.

## Deploy (Vercel + Turso, both free, no card)

1. Create a Turso database. Copy its URL (`libsql://...`) and make a read/write token.
2. Import this repo in Vercel.
3. Add three environment variables: `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET` (any random string, 32+ characters).
4. Deploy, open the site, create the admin account.

Tables are created on first request.

## Security notes

- Passwords are hashed with PBKDF2-SHA256 (120,000 rounds, random salt). Sessions are signed tokens that expire after 12 hours, and every request re-checks that the user still exists and is active, so disabling a user cuts access at once.
- Five wrong passwords lock that username for 10 minutes.
- All SQL uses bound parameters. All page text is inserted as text, never as HTML.

## Tests

`npm test` runs 17 tests against a real SQLite database through the same code that runs in production: roles, lockout, token tampering, double booking, payments and balances, last-admin protection, export safety, and the Turso adapter.

## Limits

- No email or SMS reminders.
- No tokens revoke on sign-out; a token stays valid until it expires or the user is disabled.
- Times are the clinic's local time as typed. There is no time zone handling. Payment times are shown in UTC.
- One clinic per deployment.
- Visit notes are plain text, not encrypted in the database. Turso encrypts data at rest on its side.
