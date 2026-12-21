import { Pool } from 'pg';

// One shared pool: it keeps a few connections open and reuses them,
// because opening a new Postgres connection per request is slow.
export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
