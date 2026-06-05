import { Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AuthenticatedRequest } from '../controllers/examController';

// CRIT-4 FIX: FAIL CLOSED — Missing JWT secret kills the process immediately
const jwtSecret = process.env.SUPABASE_JWT_SECRET;

if (!jwtSecret) {
  throw new Error('FATAL: Missing SUPABASE_JWT_SECRET in environment variables.');
}

/**
 * Supabase JWT Authentication Middleware
 * 
 * Verifies the Bearer token from the Authorization header using the
 * project's JWT secret. Extracts the `sub` claim (Supabase user ID)
 * and attaches it to `req.user`.
 * 
 * SECURITY RULES ENFORCED:
 * 1. Missing/malformed Authorization header → 401
 * 2. Expired or tampered token → 401
 * 3. Missing `sub` claim in decoded payload → 401
 * 4. All error messages are generic to avoid leaking internal details
 */
export const authMiddleware = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing or malformed Authorization header' });
      return;
    }

    // Extract token after "Bearer "
    const token = authHeader.slice(7);

    if (!token || token.length === 0) {
      res.status(401).json({ error: 'Unauthorized: Empty token' });
      return;
    }

    // Verify and decode — throws on expiry, tampering, or bad signature
    const decoded = jwt.verify(token, jwtSecret) as jwt.JwtPayload;

    // Supabase stores the user UUID in the `sub` claim
    if (!decoded || typeof decoded.sub !== 'string' || decoded.sub.length === 0) {
      res.status(401).json({ error: 'Unauthorized: Invalid token payload' });
      return;
    }

    // Attach authenticated user to request object
    req.user = { id: decoded.sub };

    next();
  } catch (err) {
    // jwt.verify throws JsonWebTokenError, TokenExpiredError, NotBeforeError
    // All are auth failures — do not leak specifics to the client
    if (err instanceof jwt.TokenExpiredError) {
      res.status(401).json({ error: 'Unauthorized: Token expired' });
      return;
    }

    if (err instanceof jwt.JsonWebTokenError) {
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }

    console.error('[AuthMiddleware] Unexpected error during token verification:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
