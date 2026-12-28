// =====================================================================
//  TIER 2 : BACKEND
// =====================================================================
//  Every business rule in this application lives in this file.
//
//  The frontend decides nothing - it only displays and collects.
//  The database decides nothing - it only stores and protects.
//  Everything in between is here.
//
//  Read this file top to bottom and you know the whole application.
// =====================================================================

// Loads backend/.env into process.env. Must run before anything that
// reads process.env, which is why it is the very first line.
require('dotenv').config();

const client = require('prom-client');

const register = new client.Registry();

client.collectDefaultMetrics({ register });

const httpRequestCounter = new client.Counter({
  name: 'helpdesk_http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register]
});

const httpRequestDuration = new client.Histogram({
  name: 'helpdesk_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register]
});


const express = require('express');
const cors    = require('cors');
const bcrypt  = require('bcryptjs');
const pool    = require('./db');
const auth    = require('./auth');

const app = express();

// CORS: browsers block a page on one origin from calling an API on a
// different origin unless the API says it is allowed. Our frontend is
// on :8080 and this API is on :3000 - different origins - so without
// this every request would fail in the browser.
//
// For a real deployment you would restrict this to your own domain
// rather than allowing everyone.
app.use(cors());

// Parses an incoming JSON body into req.body.
// Without this, req.body is undefined.
app.use(express.json());

// Prometheus HTTP request monitoring
app.use((req, res, next) => {
  const start = Date.now();

  res.on('finish', () => {
    const route = req.route?.path || 'unmatched';

    httpRequestCounter.inc({
      method: req.method,
      route,
      status_code: res.statusCode
    });

    httpRequestDuration.observe(
      {
        method: req.method,
        route,
        status_code: res.statusCode
      },
      (Date.now() - start) / 1000
    );
  });

  next();
});


// ---------------------------------------------------------------------
//  BUSINESS RULES, stated once, in one place
// ---------------------------------------------------------------------
//  How long each priority gets before it counts as overdue.
//  This lives in the backend so there is exactly one answer. If it
//  also lived in the frontend, the two would drift apart.
const SLA_HOURS = { CRITICAL: 4, HIGH: 8, MEDIUM: 24, LOW: 72 };

const CATEGORIES = ['Hardware', 'Software', 'Network', 'Access', 'Email'];
const STATUSES   = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];


// =====================================================================
//  HEALTH
// =====================================================================
//  A tiny endpoint that answers "is this service actually working?"
//
//  It does not just return "ok" - it runs a real query. A backend that
//  is running but cannot reach its database is NOT healthy, and this
//  catches exactly that case.
//
//  Later, a load balancer will call this every few seconds and stop
//  sending traffic to any copy that stops answering.
// =====================================================================
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch (err) {
    console.error('Health check DB error:', err.message);
    res.status(503).json({ status: 'error', database: 'unreachable' });
  }
});


// =====================================================================
//  AUTH ROUTES
// =====================================================================

// ---------------------------------------------------------------------
//  POST /api/auth/register
// ---------------------------------------------------------------------
app.post('/api/auth/register', async (req, res, next) => {
  const { name, email, password, department } = req.body || {};

  // VALIDATE FIRST, ALWAYS.
  // The browser form also checks these, but that check is only a
  // convenience - anyone can call this endpoint directly with curl
  // and skip the form entirely. This check is the real one.
  if (!name || !email || !password || password.length < 8) {
    return res.status(400).json({
      error: 'Name, email and a password of at least 8 characters are required'
    });
  }

  try {
    // Cost factor 10 means bcrypt runs 2^10 rounds internally. It is
    // deliberately slow (~100ms) so that someone who steals the table
    // cannot test millions of guesses per second against it.
    const hash = await bcrypt.hash(password, 10);

    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, department)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, role, department`,
      //        ^^^^^^^^^ note: password_hash deliberately not returned
      [name, email.toLowerCase().trim(), hash, department || null]
    );

    res.status(201).json({ user: rows[0], token: auth.sign(rows[0]) });

  } catch (err) {
    // 23505 is the Postgres error code for "unique constraint violated",
    // which here can only mean the email is already taken. Catching the
    // specific code lets us give a useful message instead of a generic
    // 500, without having to run a SELECT first to check.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That email is already registered' });
    }
    next(err);               // anything else: hand to the error handler
  }
});


// ---------------------------------------------------------------------
//  POST /api/auth/login
// ---------------------------------------------------------------------
app.post('/api/auth/login', async (req, res, next) => {
  const { email, password } = req.body || {};

  try {
    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [String(email || '').toLowerCase().trim()]
    );
    const user = rows[0];

    // SECURITY NOTE: one message for both failures.
    // If we said "no such email" for one and "wrong password" for the
    // other, an attacker could discover which emails have accounts.
    if (!user || !(await bcrypt.compare(String(password || ''), user.password_hash))) {
      return res.status(401).json({ error: 'Incorrect email or password' });
    }

    // Never send the hash to the client, even though it is "only" a hash.
    delete user.password_hash;

    res.json({ user, token: auth.sign(user) });
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  GET /api/auth/me
// ---------------------------------------------------------------------
//  Lets the frontend ask "am I still signed in, and as whom?" when the
//  page is reloaded and all it has is a token in localStorage.
//  No database query needed - the answer is already inside the token.
// ---------------------------------------------------------------------
app.get('/api/auth/me', auth.required, (req, res) => res.json(req.user));


// ---------------------------------------------------------------------
//  GET /api/users/agents
// ---------------------------------------------------------------------
//  Powers the "assign to" dropdown on the ticket detail screen.
//
//  Agent-only on purpose: a regular employee has no business
//  enumerating the company's support staff. Note it returns id and
//  name only - never emails, never roles, never anything else from
//  the users table. Return the minimum a screen actually needs.
// ---------------------------------------------------------------------
app.get('/api/users/agents', auth.required, auth.agentOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name FROM users WHERE role = 'agent' ORDER BY name`
    );
    res.json(rows);
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  POST /api/users      agents add a team member
// ---------------------------------------------------------------------
//  Different from /api/auth/register in one important way: this one
//  may create an AGENT.
//
//  Self-registration can never do that - anyone who could sign
//  themselves up as an agent would instantly see every ticket in the
//  company. Promoting someone has to be done BY an agent, which is
//  what auth.agentOnly enforces here.
// ---------------------------------------------------------------------
app.post('/api/users', auth.required, auth.agentOnly, async (req, res, next) => {
  const { name, email, password, department, role } = req.body || {};

  if (!name || !email || !password || password.length < 8) {
    return res.status(400).json({
      error: 'Name, email and a password of at least 8 characters are required'
    });
  }

  // Default to the least privilege. Only an explicit 'agent' grants more.
  const newRole = role === 'agent' ? 'agent' : 'user';

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, department, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, role, department`,
      [name.trim(), email.toLowerCase().trim(), hash, department || null, newRole]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That email is already registered' });
    }
    next(err);
  }
});


// =====================================================================
//  TICKET ROUTES
// =====================================================================

// ---------------------------------------------------------------------
//  GET /api/tickets
// ---------------------------------------------------------------------
//  THE MOST IMPORTANT RULE IN THE APPLICATION:
//  a regular user may see only their own tickets; an agent sees all.
//
//  Notice this is done by adding a WHERE clause, not by fetching
//  everything and filtering afterwards. The other users' tickets never
//  leave the database at all, so they cannot leak.
// ---------------------------------------------------------------------
app.get('/api/tickets', auth.required, async (req, res, next) => {
  const { status, priority, mine } = req.query;

  // We build the WHERE clause piece by piece because the filters are
  // optional. `params` collects the values in the same order.
  const where  = [];
  const params = [];

  if (req.user.role !== 'agent') {
    // req.user.id comes from the verified token, NOT from the request.
    // A user cannot ask for someone else's tickets by changing a URL.
    params.push(req.user.id);
    where.push(`t.raised_by = $${params.length}`);
  } else if (mine === 'true') {
    // An agent optionally narrowing to their own assigned queue.
    params.push(req.user.id);
    where.push(`t.assigned_to = $${params.length}`);
  }

  if (status)   { params.push(status);   where.push(`t.status   = $${params.length}`); }
  if (priority) { params.push(priority); where.push(`t.priority = $${params.length}`); }

  try {
    const { rows } = await pool.query(
      `SELECT t.*,
              u.name AS raised_by_name,
              a.name AS assigned_to_name,

              -- Worked out fresh on every query, never stored,
              -- because the answer changes as time passes.
              (t.status IN ('OPEN','IN_PROGRESS') AND t.sla_due_at < now())
                AS sla_breached

       FROM tickets t
       -- JOIN: the ticket stores raised_by = 2, but the screen needs
       -- to show "Ravi Kumar". The join fetches the name in the same
       -- round trip instead of a second query per ticket.
       JOIN      users u ON u.id = t.raised_by
       -- LEFT JOIN, because assigned_to may be NULL. A plain JOIN
       -- would silently drop every unassigned ticket.
       LEFT JOIN users a ON a.id = t.assigned_to

       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}

       -- Sort by urgency, not by id: critical tickets must be at the
       -- top of an agent's screen. CASE turns the text priority into
       -- a number we can order by.
       ORDER BY
         CASE t.priority
              WHEN 'CRITICAL' THEN 1
              WHEN 'HIGH'     THEN 2
              WHEN 'MEDIUM'   THEN 3
              ELSE 4 END,
         t.created_at DESC`,
      params
    );
    res.json(rows);
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  GET /api/tickets/:id      one ticket plus its conversation
// ---------------------------------------------------------------------
app.get('/api/tickets/:id', auth.required, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.*, u.name AS raised_by_name, a.name AS assigned_to_name
       FROM tickets t
       JOIN      users u ON u.id = t.raised_by
       LEFT JOIN users a ON a.id = t.assigned_to
       WHERE t.id = $1`,
      [req.params.id]
    );

    const ticket = rows[0];
    if (!ticket) return res.status(404).json({ error: 'No such ticket' });

    // OWNERSHIP CHECK.
    // The list endpoint above filters by user, but this endpoint takes
    // an id directly - so without this check, user 3 could simply
    // request /api/tickets/1 and read user 2's ticket.
    //
    // This is the classic vulnerability known as IDOR
    // (Insecure Direct Object Reference). Any endpoint that accepts an
    // id needs a check like this one.
    if (req.user.role !== 'agent' && ticket.raised_by !== req.user.id) {
      return res.status(403).json({ error: 'That ticket is not yours' });
    }

    const { rows: comments } = await pool.query(
      `SELECT c.*, u.name AS author_name, u.role AS author_role
       FROM comments c
       JOIN users u ON u.id = c.author_id
       WHERE c.ticket_id = $1
       ORDER BY c.created_at`,     // oldest first, like a chat
      [req.params.id]
    );

    // Send the ticket with its comments nested inside, so the frontend
    // needs one request instead of two.
    res.json({ ...ticket, comments });
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  POST /api/tickets      raise a ticket
// ---------------------------------------------------------------------
//  The browser sends 4 fields. The row ends up with 12 columns.
//  The 8 it did not send are decided here or by the database.
//  That gap is the whole reason the middle tier exists.
// ---------------------------------------------------------------------
app.post('/api/tickets', auth.required, async (req, res, next) => {
  const { title, description, category, priority } = req.body || {};

  if (!title || title.trim().length < 5) {
    return res.status(400).json({ error: 'Give the ticket a title of at least 5 characters' });
  }
  if (!description || description.trim().length < 10) {
    return res.status(400).json({ error: 'Describe the problem in at least 10 characters' });
  }

  // Never trust a dropdown. The browser offers five categories, but a
  // direct API call could send anything at all.
  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({ error: `Category must be one of: ${CATEGORIES.join(', ')}` });
  }

  const pri = (priority || 'MEDIUM').toUpperCase();
  if (!SLA_HOURS[pri]) {
    return res.status(400).json({ error: 'Priority must be LOW, MEDIUM, HIGH or CRITICAL' });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO tickets (title, description, category, priority, raised_by, sla_due_at)
       VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' hours')::interval)
       RETURNING *`,
      [
        title.trim(),
        description.trim(),
        category,
        pri,

        // raised_by comes from the TOKEN, never from the request body.
        // If we took it from req.body, anyone could raise tickets in
        // a colleague's name.
        req.user.id,

        // The deadline, computed here. The client never sends it, so
        // nobody can give themselves a week to fix a critical fault.
        String(SLA_HOURS[pri])
      ]
    );

    // 201 Created, not 200. The status code tells the client that a
    // new thing now exists.
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  PATCH /api/tickets/:id      agents only
// ---------------------------------------------------------------------
//  PATCH, not PUT: we are changing a few fields, not replacing the
//  whole ticket.
//
//  Two middlewares run before the handler, in order:
//    auth.required  - are you signed in?
//    auth.agentOnly - are you an agent?
//  The handler only ever runs if both passed.
// ---------------------------------------------------------------------
app.patch('/api/tickets/:id', auth.required, auth.agentOnly, async (req, res, next) => {
  const { status, priority, assigned_to } = req.body || {};

  // Build the SET clause from whichever fields were actually sent, so
  // a caller can change just the status without clearing everything else.
  const sets   = [];
  const params = [];

  if (status) {
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ error: 'That is not a valid status' });
    }
    params.push(status);
    sets.push(`status = $${params.length}`);

    // Side effect of resolving: stamp the time. This is the kind of
    // rule that belongs in the backend - the client should not have
    // to know to send resolved_at, and should not be trusted to.
    if (status === 'RESOLVED') sets.push('resolved_at = now()');
  }

  if (priority) {
    if (!SLA_HOURS[priority]) {
      return res.status(400).json({ error: 'That is not a valid priority' });
    }
    params.push(priority);
    sets.push(`priority = $${params.length}`);
  }

  // `!== undefined` rather than a truthiness check, because sending
  // null is meaningful here: it means "unassign this ticket".
  if (assigned_to !== undefined) {
    params.push(assigned_to || null);
    sets.push(`assigned_to = $${params.length}`);
  }

  if (sets.length === 0) {
    return res.status(400).json({ error: 'Nothing to update' });
  }

  sets.push('updated_at = now()');
  params.push(req.params.id);          // the id is the LAST parameter

  try {
    const { rows } = await pool.query(
      `UPDATE tickets SET ${sets.join(', ')}
       WHERE id = $${params.length}
       RETURNING *`,
      params
    );
    if (!rows[0]) return res.status(404).json({ error: 'No such ticket' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});


// ---------------------------------------------------------------------
//  POST /api/tickets/:id/comments
// ---------------------------------------------------------------------
app.post('/api/tickets/:id/comments', auth.required, async (req, res, next) => {
  const { body } = req.body || {};
  if (!body || !body.trim()) {
    return res.status(400).json({ error: 'Write something first' });
  }

  try {
    // Same ownership check as the detail route. Every endpoint that
    // touches a ticket by id needs it - there is no shortcut.
    const { rows: found } = await pool.query(
      'SELECT raised_by FROM tickets WHERE id = $1', [req.params.id]
    );
    if (!found[0]) return res.status(404).json({ error: 'No such ticket' });

    if (req.user.role !== 'agent' && found[0].raised_by !== req.user.id) {
      return res.status(403).json({ error: 'That ticket is not yours' });
    }

    const { rows } = await pool.query(
      `INSERT INTO comments (ticket_id, author_id, body)
       VALUES ($1, $2, $3) RETURNING *`,
      [req.params.id, req.user.id, body.trim()]
    );

    // Touch the ticket so "last activity" ordering stays meaningful.
    await pool.query('UPDATE tickets SET updated_at = now() WHERE id = $1',
                     [req.params.id]);

    // Attach the author's name from the token so the frontend can
    // render the new comment immediately, without re-fetching.
    res.status(201).json({
      ...rows[0],
      author_name: req.user.name,
      author_role: req.user.role
    });
  } catch (err) { next(err); }
});


// =====================================================================
//  DASHBOARD STATS
// =====================================================================
//  All the counting happens in SQL, in one round trip, rather than
//  fetching every ticket and counting in JavaScript. The database is
//  far better at this, and it means we transfer five numbers instead
//  of five thousand rows.
// =====================================================================
app.get('/api/stats', auth.required, async (req, res, next) => {
  // The same visibility rule as the ticket list: an employee's
  // dashboard counts only their own tickets.
  const scope  = req.user.role === 'agent' ? '' : 'WHERE raised_by = $1';
  const params = req.user.role === 'agent' ? []  : [req.user.id];

  try {
    const { rows } = await pool.query(
      `SELECT
         -- COUNT(*) FILTER (WHERE ...) counts only matching rows.
         -- This gets every number in a single pass over the table.
         COUNT(*) FILTER (WHERE status = 'OPEN')                 AS open,
         COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')          AS in_progress,
         COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED')) AS closed,

         COUNT(*) FILTER (WHERE status IN ('OPEN','IN_PROGRESS')
                            AND sla_due_at < now())              AS breached,

         -- resolved_at minus created_at gives an interval.
         -- EXTRACT(EPOCH ...) converts it to seconds; / 3600 -> hours.
         -- The FILTER skips unresolved tickets, which would otherwise
         -- drag the average towards nothing.
         ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600)
               FILTER (WHERE resolved_at IS NOT NULL)::numeric, 1) AS avg_hours

       FROM tickets ${scope}`,
      params
    );

    const byCategory = await pool.query(
      `SELECT category, COUNT(*)::int AS count
       FROM tickets ${scope}
       GROUP BY category
       ORDER BY count DESC`,
      params
    );

    res.json({ ...rows[0], by_category: byCategory.rows });
  } catch (err) { next(err); }
});


// =====================================================================
//  FALLBACKS - these must be LAST
// =====================================================================
//  Express tries routes in the order they were registered. Anything
//  that reaches here matched nothing above.

// Prometheus metrics endpoint
app.get('/metrics', async (req, res, next) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    next(err);
  }
});

// 404 fallback - must come AFTER all routes
app.use((req, res) => {
  res.status(404).json({ error: 'No such endpoint' });
});

// THE ERROR HANDLER.
// Express knows this is an error handler because it takes FOUR
// arguments. Remove `next` and it silently becomes an ordinary
// middleware that never runs - a classic, maddening bug.
//
// Every `next(err)` in this file lands here.
app.use((err, req, res, next) => {
  // Log the real error for ourselves...
  console.error(err);
  // ...but send the user something generic. A raw database error can
  // reveal table names and query structure, which helps an attacker.
  res.status(500).json({ error: 'Something went wrong on the server' });
});


const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
