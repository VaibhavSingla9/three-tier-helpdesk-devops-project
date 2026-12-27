// =====================================================================
//  DATABASE CONNECTION
// =====================================================================
//  This is the only file in the project that knows how to reach
//  Postgres. Every other file asks this one.
// =====================================================================


const { Pool } = require('pg');

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     Number(process.env.DB_PORT || 5432),
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME     || 'helpdesk',

  // Enable SSL for AWS RDS connections
  ssl: {
    rejectUnauthorized: false
  },

  max: 10
});

pool.on('error', err => {
  console.error('Unexpected database error:', err.message);
});

module.exports = pool;

