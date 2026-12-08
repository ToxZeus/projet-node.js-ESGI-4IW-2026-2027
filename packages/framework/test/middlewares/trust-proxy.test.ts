import { describe, expect, it } from 'vitest';
import { createContext } from '../../src/http/context.ts';
import { trustProxy } from '../../src/middlewares/trust-proxy.ts';
import { bareRequest } from '../helpers/fake-request.ts';
import { ServerResponse } from 'node:http';

const ipAfter = async (enabled: boolean, header?: string | string[]): Promise<{ ip: string; nextCalled: boolean }> => {
  const request = bareRequest();
  if (header !== undefined) {
    request.headers['x-forwarded-for'] = header;
  }
  const ctx = createContext(request, new ServerResponse(request));
  ctx.ip = '172.18.0.4';
  let nextCalled = false;
  await trustProxy(enabled)(ctx, async () => {
    nextCalled = true;
  });
  return { ip: ctx.ip, nextCalled };
};

describe('trustProxy', () => {
  it("garde l'adresse de la connexion quand il est désactivé, même avec X-Forwarded-For", async () => {
    expect(await ipAfter(false, '203.0.113.7')).toEqual({ ip: '172.18.0.4', nextCalled: true });
  });

  it("prend l'adresse transmise par le proxy", async () => {
    expect(await ipAfter(true, '203.0.113.7')).toEqual({ ip: '203.0.113.7', nextCalled: true });
  });

  it("garde la dernière adresse : les précédentes viennent du client et peuvent être inventées", async () => {
    expect((await ipAfter(true, '1.2.3.4, 10.0.0.1,  203.0.113.7 ')).ip).toBe('203.0.113.7');
  });

  it("accepte l'en-tête répété", async () => {
    expect((await ipAfter(true, ['1.2.3.4', '203.0.113.7'])).ip).toBe('203.0.113.7');
  });

  it("garde l'adresse de la connexion si l'en-tête est absent ou vide", async () => {
    expect((await ipAfter(true)).ip).toBe('172.18.0.4');
    expect((await ipAfter(true, ' , ')).ip).toBe('172.18.0.4');
  });
});
