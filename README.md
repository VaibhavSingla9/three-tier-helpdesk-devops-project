# HelpDesk — a three-tier IT ticketing system

An employee raises a ticket. A support agent picks it up, works it, closes it.

This project exists to demonstrate **three-tier architecture**. The code is
commented throughout to explain *why* each decision was made, not just what
each line does. Read the comments alongside this file.

There is deliberately **no Docker, no Terraform and no CI/CD here**. This is
the application only.

---

## What "three-tier" actually means

    frontend/     TIER 1   Shows screens, collects input.      Decides nothing.
    backend/      TIER 2   Every business rule.                Decides everything.
    database/     TIER 3   Stores data, protects integrity.    Decides nothing.

**Dependencies point one way only.** The frontend knows the backend exists.
The backend knows the database exists. Neither of those is true in reverse —
Postgres has no idea a web app is using it.

The single most useful test of whether you have built this correctly:

> Could someone with `curl` and no browser do something they should not be
> able to do?

If yes, a rule is sitting in the frontend that belongs in the backend.

---

## Setup

### 1. Database

    createdb helpdesk
    psql -d helpdesk -f database/schema.sql

Confirm it worked:

    psql -d helpdesk -c "SELECT id, title, status FROM tickets;"

Five rows should come back. **Tier 3 now works.**

### 2. Backend

    cd backend
    cp .env.example .env        # then edit DB_PASSWORD and JWT_SECRET
    npm install
    npm start

Confirm it worked:

    curl http://localhost:3000/api/health
    # {"status":"ok","database":"connected"}

That response proves two things at once: the backend is running, *and* it can
reach the database. **Tier 2 now works.**

### 3. Frontend

In a second terminal:

    cd frontend
    python3 -m http.server 8080

Open <http://localhost:8080>

### Creating people

Two ways, and the difference matters:

- **"Create one" on the login screen** calls `/api/auth/register`, which
  *always* makes a regular employee. There is no way to make yourself an
  agent — anyone who could would instantly see every ticket in the company.
- **"Add member" inside the app** calls `/api/users`, which *can* create an
  agent. The button only appears for agents, and `auth.agentOnly` on the
  backend is what actually enforces it.

**Build in this order every time.** If something breaks later, the health
endpoint tells you instantly which of the two tiers is at fault.

### Logins

All three accounts use the password `password123`.

| Email           | Role     | Sees                  |
|-----------------|----------|-----------------------|
| `asha@corp.com` | agent    | every ticket          |
| `ravi@corp.com` | employee | only his own tickets  |
| `neha@corp.com` | employee | only her own tickets  |

---

## The files

| File | What it holds |
|------|---------------|
| `database/schema.sql` | Three tables, their constraints and indexes, plus seed data |
| `backend/db.js` | The connection pool. The only file that knows how to reach Postgres |
| `backend/auth.js` | Token signing, and the two middlewares that guard routes |
| `backend/server.js` | Every route and every business rule. Read this one first |
| `backend/.env.example` | Template for your real `.env`, which is never committed |
| `frontend/index.html` | The five screens, as markup |
| `frontend/app.js` | Screen rendering and the single `api()` function |
| `frontend/style.css` | Presentation only |

`backend/server.js` is the heart of the project. If you read one file, read
that one — top to bottom, it *is* the application.

---

## How a ticket flows

**1. Ravi signs in.** The backend checks his password against the stored
bcrypt hash and returns a token containing `id: 2, role: user`. Nothing is
written to the database; signing in is a read.

**2. He fills the form.** The browser sends four fields and nothing else:

    title, description, category, priority

**3. The backend decides the rest.** Before touching the database it works
out three things the browser never sent:

- **who raised it** — read from the token, never from the form, so nobody
  can raise a ticket in a colleague's name
- **the deadline** — `now() + 4 hours` for CRITICAL, so nobody can give
  themselves a week to fix an outage
- **the starting status** — always `OPEN`, so nobody can create a ticket
  that is already resolved

**4. One row is inserted.** The browser supplied 4 values; the row has 12
columns. *That gap is the entire reason the middle tier exists.*

**5. Asha opens her queue.** She is an agent, so the backend returns every
ticket. Had Ravi opened his list, the backend would have added
`WHERE raised_by = 2`. The other tickets never leave the database.

**6. She assigns it to herself and starts work.** The same row is updated:
`assigned_to` becomes `1`, `status` becomes `IN_PROGRESS`.

**7. They talk.** Each reply is a new row in `comments` pointing back at
`ticket_id = 1`. The ticket row itself does not change shape.

**8. She resolves it.** `status` → `RESOLVED`, and `resolved_at` is stamped.
With `created_at` already stored, the difference between the two is where
"average resolution time" on the dashboard comes from.

**9. It closes.** `status` → `CLOSED`. The row stays forever. Nothing is
ever deleted — your history is your metrics.

**The shape of it:** one row in `tickets`, updated in place, with rows
accumulating in `comments` alongside it. A ticket is never copied between
tables as it progresses. The `status` column *is* its position in the
lifecycle.

---

## The API

| Method | Path | Who | Does |
|--------|------|-----|------|
| GET | `/api/health` | anyone | is the service up and connected? |
| POST | `/api/auth/register` | anyone | create an account |
| POST | `/api/auth/login` | anyone | returns a token |
| GET | `/api/auth/me` | signed in | who am I? |
| POST | `/api/users` | **agent only** | add a team member, optionally another agent |
| GET | `/api/users/agents` | **agent only** | agent list, for the assignee dropdown |
| GET | `/api/tickets` | signed in | list; filters `?status= &priority= &mine=` |
| GET | `/api/tickets/:id` | signed in | ticket plus its comment thread |
| POST | `/api/tickets` | signed in | raise a ticket |
| PATCH | `/api/tickets/:id` | **agent only** | status, priority, assignee |
| POST | `/api/tickets/:id/comments` | signed in | add a reply |
| GET | `/api/stats` | signed in | counts, breaches, average resolution |

Status codes used: `200` ok, `201` created, `400` your input was invalid,
`401` you are not signed in, `403` you are signed in but not allowed,
`404` not found, `409` conflict, `500` our fault.

Every error response has the same shape: `{ "error": "a readable message" }`

---

## The SLA rule

Set by the backend when the ticket is created. The browser never sends it.

| Priority | Deadline |
|----------|----------|
| CRITICAL | 4 hours  |
| HIGH     | 8 hours  |
| MEDIUM   | 24 hours |
| LOW      | 72 hours |

A ticket counts as **breached** when it is still `OPEN` or `IN_PROGRESS`
past its `sla_due_at`.

Note there is **no `sla_breached` column** in the database. Whether a ticket
is overdue depends on the current time, which keeps changing — a stored value
would be wrong a second after it was written. It is calculated in the query
instead.

> **Store facts. Calculate anything that depends on "now".**

---

## Prove to yourself that the tiers are separate

These four experiments are worth doing. They are also good interview answers,
because you will have actually tried them.

**1. The data does not live in your app.**

Stop the backend. Then, with nothing running:

    psql -d helpdesk -c "SELECT COUNT(*) FROM tickets;"

The rows are still there. The backend stores nothing; it is a translator
between HTTP and SQL.

**2. Visibility is enforced on the server.**

Sign in as Ravi — three tickets. Sign in as Asha — five. The frontend sends
an identical request both times. It could not filter even if it wanted to,
because it never receives the other tickets.

**3. Hiding a button is not security.**

Sign in as Ravi, open devtools, and try to change a ticket directly:

    curl -X PATCH http://localhost:3000/api/tickets/1 \
         -H "Authorization: Bearer <ravi's token>" \
         -H "Content-Type: application/json" \
         -d '{"status":"CLOSED"}'

`403 Only support agents can do that`. The frontend hid the dropdown as a
courtesy; `auth.agentOnly` is what actually stops him.

**4. The deadline cannot be faked.**

Raise a CRITICAL ticket, then check it:

    psql -d helpdesk -c "SELECT sla_due_at - created_at FROM tickets ORDER BY id DESC LIMIT 1;"

Exactly four hours. Try sending your own `sla_due_at` in the request body —
it is ignored, because the backend never reads it.

---

## Decisions, and why

**No frontend framework.** React means a build step, a bundler and a
dependency tree. None of that makes the architecture clearer, and all of it
is more that can break. Plain JavaScript keeps the focus on the tier split.

**Raw SQL, no ORM.** An ORM is nicer to write but hides what reaches the
database. Writing the SQL yourself means you can explain your own queries and
point at why each index exists.

**Parameterised queries everywhere** — `$1`, `$2`, never string
concatenation. This is what prevents SQL injection. There is no exception
to this rule.

**Passwords hashed with bcrypt**, cost 10. Deliberately slow, so a stolen
table cannot be brute-forced quickly. The hash is never returned by any
endpoint.

**One `api()` function in the frontend.** Token attachment, error handling
and session expiry are written once instead of at twenty call sites.

**Everything escaped before it enters the DOM.** `esc()` in `app.js`
explains the attack it prevents.

---

## Known gaps, and they are deliberate

Worth being able to name these — being asked "what would you improve?" is
near-certain, and "nothing" is the wrong answer.

- **No automated tests.** The highest-value addition. Start with the
  permission rules.
- **Schema changes are manual.** A real project uses a migration tool
  (Knex, Flyway) so changes are versioned and repeatable.
- **CORS allows every origin.** Fine locally; restrict it to your own
  domain before this is public.
- **No rate limiting.** The login endpoint can be hammered indefinitely.
- **No pagination.** `GET /api/tickets` returns everything. Fine at five
  tickets, not at fifty thousand.
- **SLA breach is computed per request.** Correct and simple. A background
  job that flags breaches and notifies people would be the next step — and
  the natural place to add a fourth moving part.
