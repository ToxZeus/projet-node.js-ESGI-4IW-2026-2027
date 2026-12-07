import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import type { Context } from '../../src/http/context.ts';
import { createContext } from '../../src/http/context.ts';

// Requête « minimale » : les types de Node autorisent une URL et une méthode absentes, et un socket
// non connecté n'a pas d'adresse distante. Un vrai serveur ne produit jamais ce cas, mais le framework
// doit le supporter sans planter : ces requêtes servent à tester ces valeurs de repli.
export const bareRequest = (): IncomingMessage => {
  const request = new IncomingMessage(new Socket());
  request.url = undefined;
  request.method = undefined;
  return request;
};

export const bareContext = (): Context => {
  const request = bareRequest();
  return createContext(request, new ServerResponse(request));
};
