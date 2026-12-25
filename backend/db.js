// =====================================================================
//  DATABASE CONNECTION
// =====================================================================
//  This is the only file in the project that knows how to reach
//  Postgres. Every other file asks this one.
// =====================================================================

const { Pool } = require('pg');

// WHY A POOL AND NOT A SINGLE CONNECTION?
// Opening a database connection is slow (a TCP handshake plus
// authentication). A pool opens a handful of connections once and
// lends them out to requests as needed, then takes them back.
// Without it, every API call would pay that startup cost.
const pool = new Pool({
  // process.env reads environment variables, which come from the
  // .env file in development and from the hosting platform later.
  //
  // WHY NOT JUST WRITE THE PASSWORD HERE?
  //  1. It would end up in Git, visible to anyone with the repo.
  //  2. The same code must run against a local database and a real
  //     one. Only the variables change, never the code.
  //
  // The `||` gives a fallback for local development, so the app
  // still starts if you have not made a .env yet.
  host:     process.env.DB_HOST     || 'localhost',
  port:     Number(process.env.DB_PORT || 5432),
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME     || 'helpdesk',

  max: 10                  // at most 10 connections open at once
});

// A pooled connection can die quietly in the background (database
// restarted, network blip). Without this listener, that would crash
// the whole Node process. With it, we log and carry on - the pool
// replaces the dead connection by itself.
pool.on('error', err => {
  console.error('Unexpected database error:', err.message);
});

module.exports = pool;
