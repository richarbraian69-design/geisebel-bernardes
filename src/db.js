'use strict';

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL nao definida. O app precisa de um Postgres.');
  process.exit(1);
}

// Railway entrega certificado proprio no proxy publico; na rede interna nao ha TLS.
const precisaSsl = /[?&]sslmode=require/.test(url) || /\.proxy\.rlwy\.net|\.railway\.app/.test(url);

const pool = new Pool({
  connectionString: url,
  ssl: precisaSsl ? { rejectUnauthorized: false } : false,
  max: Number(process.env.PG_POOL_MAX) || 8,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (e) => console.error('Erro ocioso no pool do Postgres:', e.message));

const q = (text, params) => pool.query(text, params);

async function migrar() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(sql);
  console.log('Schema aplicado.');
}

/* ---------- config ---------- */

async function lerConfig() {
  const { rows } = await q('SELECT chave, valor FROM config');
  const out = {};
  for (const r of rows) out[r.chave] = r.valor;
  return out;
}

async function gravarConfig(chave, valor) {
  await q(
    `INSERT INTO config (chave, valor, atualizado_em) VALUES ($1, $2, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`,
    [chave, String(valor)]
  );
}

const num = (v, padrao = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : padrao;
};

module.exports = { pool, q, migrar, lerConfig, gravarConfig, num };
