import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';

export type Role = 'fan' | 'admin';

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}

// The token is signed, not encrypted: anyone can read the role inside it,
// but nobody can change it without the secret.
export function issueToken(user: { id: number; role: Role }): string {
  return jwt.sign({ sub: String(user.id), role: user.role }, secret(), { expiresIn: '7d' });
}

// 401 = we don't know who you are (no token or a bad one).
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    res.status(401).json({ error: 'missing token' });
    return;
  }
  try {
    const p = jwt.verify(token, secret()) as { sub: string; role: Role };
    res.locals.user = { id: Number(p.sub), role: p.role };
    next();
  } catch {
    res.status(401).json({ error: 'invalid or expired token' });
  }
}

// 403 = we know who you are, but you are not allowed.
export const requireRole = (role: Role) =>
  (_req: Request, res: Response, next: NextFunction) => {
    if (res.locals.user?.role === role) next();
    else res.status(403).json({ error: 'forbidden' });
  };
