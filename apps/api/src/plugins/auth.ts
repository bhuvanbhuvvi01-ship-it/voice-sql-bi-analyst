import fp from 'fastify-plugin';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '../db/schema.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export const SESSION_COOKIE = 'vox_session';

export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: SessionUser;
    user: SessionUser;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (role: Role) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Best-effort, synchronous identity for rate-limit keys (never throws). */
    sessionKey: (req: FastifyRequest) => string;
  }
}

/** Role hierarchy: ADMIN ⊇ ANALYST ⊇ VIEWER. */
const RANK: Record<Role, number> = { VIEWER: 1, ANALYST: 2, ADMIN: 3 };

export function hasAtLeast(role: Role, required: Role): boolean {
  return RANK[role] >= RANK[required];
}

export default fp<{ secret: string }>(
  async (app, opts) => {
    await app.register(cookie);
    await app.register(jwt, {
      secret: opts.secret,
      sign: { expiresIn: '12h' },
      cookie: { cookieName: SESSION_COOKIE, signed: false },
    });

    app.decorate('authenticate', async (req: FastifyRequest) => {
      try {
        // Accepts `Authorization: Bearer <jwt>` or the httpOnly session cookie.
        await req.jwtVerify();
      } catch {
        throw unauthorized();
      }
    });

    app.decorate('requireRole', (role: Role) => {
      return async (req: FastifyRequest, reply: FastifyReply) => {
        await app.authenticate(req, reply);
        if (!hasAtLeast(req.user.role, role)) throw forbidden();
      };
    });

    app.decorate('sessionKey', (req: FastifyRequest) => {
      const header = req.headers.authorization;
      const token = header?.startsWith('Bearer ') ? header.slice(7) : req.cookies?.[SESSION_COOKIE];
      if (token) {
        try {
          return `user:${app.jwt.verify<SessionUser>(token).sub}`;
        } catch {
          /* fall through to IP */
        }
      }
      return `ip:${req.ip}`;
    });
  },
  { name: 'auth' },
);
