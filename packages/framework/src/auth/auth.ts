import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

export interface TokenPayload {
  userId: number;
  role: string;
}

export const hashPassword = (password: string, cost: number): Promise<string> => {
  return bcrypt.hash(password, cost);
};

export const comparePassword = (password: string, hash: string): Promise<boolean> => {
  return bcrypt.compare(password, hash);
};

export const signToken = (payload: TokenPayload, secret: string, expiresIn: number): string => {
  return jwt.sign(payload, secret, { expiresIn });
};

export const verifyToken = (token: string, secret: string): TokenPayload | null => {
  try {
    const decoded = jwt.verify(token, secret);

    if (typeof decoded === 'string') {
      return null;
    }
    if (typeof decoded.userId !== 'number' || typeof decoded.role !== 'string') {
      return null;
    }

    return { userId: decoded.userId, role: decoded.role };
  } catch {
    return null;
  }
};
