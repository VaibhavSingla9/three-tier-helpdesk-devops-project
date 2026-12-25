-- =====================================================================
--  TIER 3 : DATABASE
-- =====================================================================
--  This file defines every table in the application and loads some
--  sample data so you have something to look at on first run.
--
--  Run it once:   psql -d helpdesk -f database/schema.sql
--
--  IMPORTANT IDEA
--  The database stores data and protects its integrity. It contains
--  NO business logic. It does not know what an "SLA" is, it does not
--  decide who may see which ticket. Those are the backend's job.
--  What the database DOES guarantee is that the data can never become
--  nonsense: no ticket without a real owner, no status spelled wrong.
-- =====================================================================


-- Drop in reverse dependency order.
-- comments points at tickets, tickets points at users, so comments
-- must go first. CASCADE also removes anything else depending on them.
DROP TABLE IF EXISTS comments CASCADE;
DROP TABLE IF EXISTS tickets  CASCADE;
DROP TABLE IF EXISTS users    CASCADE;


-- ---------------------------------------------------------------------
--  users
-- ---------------------------------------------------------------------
CREATE TABLE users (
    -- SERIAL = an auto-incrementing integer. Postgres fills it in,
    -- so we never send an id when inserting a user.
    id            SERIAL       PRIMARY KEY,

    name          VARCHAR(100) NOT NULL,

    -- UNIQUE makes the database itself reject a duplicate email.
    -- We also check for duplicates in the backend to give a friendly
    -- message, but this constraint is the real guarantee: even a bug
    -- in our code cannot create two accounts with the same email.
    email         VARCHAR(160) UNIQUE NOT NULL,

    -- We never store the password itself, only a bcrypt hash of it.
    -- A hash cannot be reversed, so if this table ever leaked, the
    -- passwords would still not be readable.
    password_hash VARCHAR(255) NOT NULL,

    -- 'user'  = an employee. Can raise tickets and see only their own.
    -- 'agent' = IT support. Sees every ticket and can change them.
    role          VARCHAR(10)  NOT NULL DEFAULT 'user',

    department    VARCHAR(60),

    -- TIMESTAMPTZ stores the time zone along with the time, so the
    -- value means the same thing wherever it is read.
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),

    -- A CHECK constraint refuses the row outright if role is anything
    -- other than these two. Typos cannot get in.
    CONSTRAINT chk_role CHECK (role IN ('user', 'agent'))
);


-- ---------------------------------------------------------------------
--  tickets
-- ---------------------------------------------------------------------
--  Each ticket is ONE row that gets updated as it moves through its
--  life. It is never copied or moved to another table. The `status`
--  column is the ticket's position in the lifecycle.
-- ---------------------------------------------------------------------
CREATE TABLE tickets (
    id          SERIAL       PRIMARY KEY,

    title       VARCHAR(200) NOT NULL,
    description TEXT         NOT NULL,   -- TEXT = no length limit
    category    VARCHAR(40)  NOT NULL,

    priority    VARCHAR(10)  NOT NULL DEFAULT 'MEDIUM',
    status      VARCHAR(12)  NOT NULL DEFAULT 'OPEN',

    -- REFERENCES users(id) is a FOREIGN KEY. It means this number must
    -- match a real row in users. You cannot create a ticket owned by
    -- user 999 if there is no user 999.
    --
    -- ON DELETE CASCADE: if that user is deleted, their tickets are
    -- deleted too, rather than being left pointing at nobody.
    raised_by   INTEGER      NOT NULL REFERENCES users(id) ON DELETE CASCADE,

    -- Nullable, because a new ticket has not been picked up yet.
    --
    -- ON DELETE SET NULL: if the agent leaves, the ticket survives and
    -- simply becomes unassigned. Deleting an agent must not destroy
    -- the company's ticket history.
    assigned_to INTEGER      REFERENCES users(id) ON DELETE SET NULL,

    -- The deadline. Calculated by the BACKEND from the priority at the
    -- moment the ticket is created. The browser never sends this.
    sla_due_at  TIMESTAMPTZ  NOT NULL,

    -- Filled in when status becomes RESOLVED. Together with created_at
    -- it gives us "how long did this take", which is what the
    -- dashboard's average resolution time is built from.
    resolved_at TIMESTAMPTZ,

    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT chk_priority CHECK (priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    CONSTRAINT chk_status   CHECK (status   IN ('OPEN','IN_PROGRESS','RESOLVED','CLOSED')),
    CONSTRAINT chk_category CHECK (category IN ('Hardware','Software','Network','Access','Email'))
);

-- NOTE: there is deliberately NO "sla_breached" column.
-- Whether a ticket is overdue depends on the current time, which keeps
-- changing. A stored value would be wrong a second after it was written.
-- We work it out in the query instead: sla_due_at < now().
-- RULE OF THUMB: store facts, calculate anything that depends on "now".


-- ---------------------------------------------------------------------
--  comments
-- ---------------------------------------------------------------------
--  The conversation on a ticket. A separate table because one ticket
--  can have any number of replies. Putting them in the tickets table
--  would mean columns like reply1, reply2, reply3 - which breaks the
--  moment someone writes a fourth reply.
-- ---------------------------------------------------------------------
CREATE TABLE comments (
    id         SERIAL PRIMARY KEY,

    -- This is the link back to the ticket. Every comment belongs to
    -- exactly one ticket. Delete the ticket and its comments go too.
    ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,

    author_id  INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
    body       TEXT    NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- ---------------------------------------------------------------------
--  Indexes
-- ---------------------------------------------------------------------
--  An index is a lookup structure the database keeps up to date so it
--  can find rows without reading the whole table. Create one on any
--  column you regularly filter or join by.
--
--  Do not index everything: each index makes writes slightly slower
--  and takes disk space. Index what you actually query.
-- ---------------------------------------------------------------------
CREATE INDEX idx_tickets_status   ON tickets  (status);
CREATE INDEX idx_tickets_raised   ON tickets  (raised_by, created_at DESC);
CREATE INDEX idx_tickets_assigned ON tickets  (assigned_to);
CREATE INDEX idx_comments_ticket  ON comments (ticket_id, created_at);


-- =====================================================================
--  SEED DATA  - sample rows so the app is not empty on first run
-- =====================================================================

-- All three passwords are: password123
-- The string below is the bcrypt hash of it. Bcrypt deliberately
-- produces a different hash each time it runs, so yours would look
-- different and still be correct.
INSERT INTO users (name, email, password_hash, role, department) VALUES
 ('Asha Verma', 'asha@corp.com', '$2b$10$Zvi/sZZiM.kpZ8yG1Wz1DuLQ0Ztvju2xaksgHy6nyjd7bLY0.hyoS', 'agent', 'IT Support'),
 ('Ravi Kumar', 'ravi@corp.com', '$2b$10$Zvi/sZZiM.kpZ8yG1Wz1DuLQ0Ztvju2xaksgHy6nyjd7bLY0.hyoS', 'user',  'Finance'),
 ('Neha Singh', 'neha@corp.com', '$2b$10$Zvi/sZZiM.kpZ8yG1Wz1DuLQ0Ztvju2xaksgHy6nyjd7bLY0.hyoS', 'user',  'Operations');

-- Ravi is user id 2, Neha is 3, Asha (the agent) is 1.
--
-- The last ticket has an sla_due_at in the PAST on purpose, so you can
-- see the "SLA breached" badge working as soon as you open the app.
INSERT INTO tickets (title, description, category, priority, status, raised_by, assigned_to, sla_due_at, created_at) VALUES
 ('Laptop will not power on',
  'Pressed the power button, no lights and no fan noise. Battery was at 60% last night.',
  'Hardware', 'CRITICAL', 'OPEN', 2, 1, now() + interval '4 hours',  now() - interval '1 hour'),

 ('Cannot access the shared drive',
  'Access denied on the finance share since this morning. It worked yesterday.',
  'Access', 'HIGH', 'IN_PROGRESS', 2, 1, now() + interval '8 hours',  now() - interval '5 hours'),

 ('Outlook keeps asking for my password',
  'The password prompt reappears every few minutes even after entering it correctly.',
  'Email', 'MEDIUM', 'OPEN', 3, NULL, now() + interval '24 hours', now() - interval '2 hours'),

 ('Request a Figma licence',
  'Need a seat for the design review work starting next month.',
  'Software', 'LOW', 'RESOLVED', 3, 1, now() + interval '72 hours', now() - interval '3 days'),

 ('Office WiFi keeps dropping',
  'Disconnects roughly every ten minutes on the second floor. Several people affected.',
  'Network', 'HIGH', 'OPEN', 3, NULL, now() - interval '2 hours',  now() - interval '10 hours');

-- Give the resolved ticket a resolution time so the dashboard
-- has something to average.
UPDATE tickets SET resolved_at = created_at + interval '26 hours'
WHERE status = 'RESOLVED';
