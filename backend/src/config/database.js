const path = require('path');
const { withRetry } = require('../services/netRetry');

const TURSO_URL = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;

let dbInstance = null;

function rowToObject(columns, row) {
  if (!columns || !row) return row;
  const obj = {};
  columns.forEach((col, i) => { obj[col] = row[i]; });
  return obj;
}

// Đọc, xóa, sửa, tạo bảng: chạy lại cho cùng kết quả. INSERT thường thì không, tránh ghi trùng.
const REPEATABLE = /^\s*(SELECT|WITH|DELETE|UPDATE|CREATE)\b/i;
const turso = (fn, repeatable) => withRetry(fn, { where: 'cơ sở dữ liệu Turso', repeatable });

function createLibsqlAdapter(client) {
  return {
    async get(sql, params = []) {
      const result = await turso(() => client.execute({ sql, args: params }), REPEATABLE.test(sql));
      if (!result.rows || result.rows.length === 0) return undefined;
      return rowToObject(result.columns, result.rows[0]);
    },
    async all(sql, params = []) {
      const result = await turso(() => client.execute({ sql, args: params }), REPEATABLE.test(sql));
      return (result.rows || []).map(row => rowToObject(result.columns, row));
    },
    async run(sql, params = []) {
      const result = await turso(() => client.execute({ sql, args: params }), REPEATABLE.test(sql));
      return {
        lastID: result.lastInsertRowid != null ? Number(result.lastInsertRowid) : undefined,
        changes: result.rowsAffected || 0,
      };
    },
    // Chạy nhiều lệnh ghi trong một giao dịch, một lần gọi mạng. statements: [[sql, args], ...]
    // repeatable: cả lô chạy lại được khi đứt mạng (đè/xóa rồi ghi, hoặc bảng có khóa chính chặn ghi trùng).
    async batch(statements, { repeatable = false } = {}) {
      if (!statements.length) return;
      await turso(() => client.batch(statements.map(([sql, args]) => ({ sql, args: args || [] })), 'write'), repeatable);
    },
    async exec(sql) {
      const statements = sql
        .split(';')
        .map(s => s.trim())
        .filter(s => s.length > 0)
        .map(s => ({ sql: s, args: [] }));
      if (statements.length > 0) {
        await client.batch(statements, 'write');
      }
    },
  };
}

async function getDb() {
  if (dbInstance) return dbInstance;

  if (TURSO_URL) {
    const { createClient } = require('@libsql/client');
    const client = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });
    dbInstance = createLibsqlAdapter(client);
    console.log('🌐 Connected to Turso cloud database');
  } else {
    const sqlite3 = require('sqlite3');
    const { open } = require('sqlite');
    const DB_PATH = process.env.DB_PATH
      ? path.resolve(process.env.DB_PATH)
      : path.join(__dirname, '../../crm.db');
    const db = await open({ filename: DB_PATH, driver: sqlite3.Database });
    await db.run('PRAGMA foreign_keys = ON');
    await db.run('PRAGMA journal_mode = WAL');
    db.batch = async (statements) => {
      if (!statements.length) return;
      await db.run('BEGIN');
      try {
        for (const [sql, args] of statements) await db.run(sql, args || []);
        await db.run('COMMIT');
      } catch (e) { await db.run('ROLLBACK').catch(() => {}); throw e; }
    };
    dbInstance = db;
    console.log(`📁 Using local SQLite: ${DB_PATH}`);
  }

  return dbInstance;
}

module.exports = { getDb, createLibsqlAdapter };
