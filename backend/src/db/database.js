// database.js — PostgreSQL connection pool and schema initialisation.
//
// All DB access in this project goes through the query() function exported
// here. We use a single Pool instance (created once at module load) so that
// Express requests share a small set of persistent connections instead of
// opening one per request.

const { Pool } = require('pg');
const fs   = require('fs');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '../../../.env') });

// -------------------------------------------------------------------
// Connection pool
// -------------------------------------------------------------------
// Pool automatically manages up to 10 connections by default.
// All config comes from environment variables — see .env.example.

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME     || 'solana_dapp',
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || '',
});

// -------------------------------------------------------------------
// query
// -------------------------------------------------------------------
// Thin wrapper around pool.query().
// All service functions use this — they never touch the pool directly.
//
// @param {string}  sql    - Parameterised SQL statement ($1, $2, …)
// @param {Array}   params - Positional parameter values
// @returns {Promise<pg.QueryResult>}

async function query(sql, params = []) {
  return pool.query(sql, params);
}

// -------------------------------------------------------------------
// initializeSchema
// -------------------------------------------------------------------
// Checks whether the subscriptions table exists via information_schema.
// If not, runs the migration SQL file to create it.
// Called once during startup — safe to call on every boot.

async function initializeSchema() {
  const { rows } = await pool.query(`
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name   = 'subscriptions'
  `);

  if (rows.length > 0) {
    console.log('[DB] Schema already exists — skipping migration.');
    return;
  }

  const migrationPath = path.join(__dirname, 'migrations', '001_initial_schema.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  await pool.query(sql);
  console.log('[DB] Migration 001_initial_schema.sql applied successfully.');
}

// -------------------------------------------------------------------
// connect
// -------------------------------------------------------------------
// Verifies the pool can reach PostgreSQL and runs schema init.
// Called once from src/index.js during startup.

async function connect() {
  // Grab a connection from the pool just to verify connectivity.
  const client = await pool.connect();
  client.release();

  const host = process.env.DB_HOST     || 'localhost';
  const port = process.env.DB_PORT     || '5432';
  const name = process.env.DB_NAME     || 'solana_dapp';
  console.log(`[DB] Connected to PostgreSQL at ${host}:${port}/${name}`);

  await initializeSchema();
}

module.exports = { query, connect, pool };
