import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  countAdmins,
  createSessionRecord,
  createUser,
  deleteSession,
  getUserByEmail,
  getUserBySessionHash,
  updateUserPasswordAndRole,
} from './db.ts';
import type { User } from '../src/shared/types.ts';

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export interface AuthenticatedRequest extends Request {
  user?: User;
  tokenHash?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function issueSessionToken(userId: string): string {
  const rawToken = `kb_${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = hashToken(rawToken);
  createSessionRecord(tokenHash, userId, SESSION_TTL_MS);
  return rawToken;
}

export function revokeSessionToken(tokenHash: string): void {
  deleteSession(tokenHash);
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const tokenHash = hashToken(token);
  const user = getUserBySessionHash(tokenHash);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }
  req.user = user;
  req.tokenHash = tokenHash;
  next();
}

export function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (token) {
    const tokenHash = hashToken(token);
    const user = getUserBySessionHash(tokenHash);
    if (user) {
      req.user = user;
      req.tokenHash = tokenHash;
    }
  }
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Admin role required for this action.' });
      return;
    }
    next();
  });
}

export function isAdminClaimOpen(): boolean {
  const envAdminPass = process.env.ADMIN_PASSWORD?.trim();
  if (envAdminPass) return false;
  return countAdmins() === 0;
}

export function syncEnvAdminAccount(): void {
  const envEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (!envEmail || !envPass) return;

  const passwordHash = hashPassword(envPass);
  const existing = getUserByEmail(envEmail);
  if (existing) {
    updateUserPasswordAndRole(existing.id, passwordHash, 'admin');
  } else {
    createUser({
      email: envEmail,
      name: 'Match Admin',
      passwordHash,
      role: 'admin',
    });
  }
}
