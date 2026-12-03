import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { comparePassword, hashPassword, signToken, verifyToken } from '../../src/auth/auth.ts';

const SECRET = 'secret-de-test';

describe('mots de passe', () => {
  it('accepte le bon mot de passe', async () => {
    const hash = await hashPassword('motdepasse', 4);
    expect(await comparePassword('motdepasse', hash)).toBe(true);
  });

  it('refuse un mauvais mot de passe', async () => {
    const hash = await hashPassword('motdepasse', 4);
    expect(await comparePassword('autre', hash)).toBe(false);
  });

  it('donne un hash différent pour le même mot de passe', async () => {
    const hash1 = await hashPassword('motdepasse', 4);
    const hash2 = await hashPassword('motdepasse', 4);
    expect(hash1).not.toBe(hash2);
  });
});

describe('jetons', () => {
  it('lit un jeton valide', () => {
    const token = signToken({ userId: 42, role: 'admin' }, SECRET, 60);
    expect(verifyToken(token, SECRET)).toEqual({ userId: 42, role: 'admin' });
  });

  it('refuse un jeton signé avec un autre secret', () => {
    const token = signToken({ userId: 42, role: 'admin' }, 'autre-secret', 60);
    expect(verifyToken(token, SECRET)).toBeNull();
  });

  it('refuse un jeton expiré', () => {
    const token = signToken({ userId: 42, role: 'admin' }, SECRET, -1);
    expect(verifyToken(token, SECRET)).toBeNull();
  });

  it('refuse un faux jeton', () => {
    expect(verifyToken('faux-jeton', SECRET)).toBeNull();
  });

  it('refuse un jeton sans userId ni role', () => {
    const token = jwt.sign({ autre: 'valeur' }, SECRET);
    expect(verifyToken(token, SECRET)).toBeNull();
  });

  it('refuse un jeton qui contient une simple chaîne', () => {
    const token = jwt.sign('bonjour', SECRET);
    expect(verifyToken(token, SECRET)).toBeNull();
  });
});
