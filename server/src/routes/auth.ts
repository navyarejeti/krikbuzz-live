import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../db';
import { issueToken } from '../auth';

export const authRouter = Router();

authRouter.post('/signup', async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (typeof email !== 'string' || !email.includes('@') ||
      typeof password !== 'string' || password.length < 6 ||
      typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'email, password (6+ chars) and name are required' });
    return;
  }
  // Cost 10 makes each hash deliberately slow, so a leaked hash is expensive to brute-force.
  const hash = await bcrypt.hash(password, 10);
  try {
    // role is never read from the body: everyone who signs up is a fan.
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)
       RETURNING id, email, name, role`,
      [email.trim().toLowerCase(), hash, name.trim()]
    );
    res.status(201).json({ token: issueToken(rows[0]), user: rows[0] });
  } catch (e: any) {
    // 23505 = Postgres unique-constraint violation (email already used).
    if (e.code === '23505') {
      res.status(409).json({ error: 'email already registered' });
      return;
    }
    throw e;
  }
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const { rows } = await pool.query(
    'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
    [String(email ?? '').trim().toLowerCase()]
  );
  const u = rows[0];
  // Same message for unknown email and wrong password, so nobody can probe which emails exist.
  if (!u || !(await bcrypt.compare(String(password ?? ''), u.password_hash))) {
    res.status(401).json({ error: 'invalid email or password' });
    return;
  }
  const { password_hash, ...user } = u;
  res.json({ token: issueToken(user), user });
});
