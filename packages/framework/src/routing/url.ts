import { compilePattern } from './pattern.ts';
import type { RouteDefinition } from './router.ts';

export type UrlParams = Record<string, string | number>;
export type UrlQuery = Record<string, string | number | boolean>;

// Encodage inverse de la résolution (splitPath décode chaque segment) : un séparateur, un point
// d'interrogation ou un espace dans une valeur reste contenu dans son segment.
const encodeSegment = (value: string): string => {
  return encodeURIComponent(value);
};

const buildQuery = (query: UrlQuery): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    search.append(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
};

// Génère l'URL d'une route nommée (version incluse) à partir des valeurs de ses paramètres.
// Un paramètre manquant, vide ou inconnu produit une erreur nommant la route et le paramètre.
export const buildUrl = (route: RouteDefinition, name: string, params: UrlParams = {}, query: UrlQuery = {}): string => {
  const used = new Set<string>();
  const parts: string[] = [];

  for (const segment of compilePattern(route.path)) {
    if (segment.type === 'static') {
      parts.push(segment.value);
      continue;
    }

    const raw = params[segment.name];
    if (raw === undefined) {
      throw new Error(`Paramètre « ${segment.name} » manquant pour la route « ${name} »`);
    }
    const value = String(raw);
    used.add(segment.name);

    if (segment.type === 'param') {
      if (value === '') {
        throw new Error(`Paramètre « ${segment.name} » vide pour la route « ${name} »`);
      }
      parts.push(encodeSegment(value) + segment.suffix);
      continue;
    }

    // Fin de chemin : les séparateurs sont gardés, chaque morceau est encodé ; aucun morceau ne peut être vide.
    const pieces = value.split('/');
    if (pieces.includes('')) {
      throw new Error(`Paramètre « ${segment.name} » invalide pour la route « ${name} » : segment vide`);
    }
    parts.push(pieces.map(encodeSegment).join('/'));
  }

  for (const key of Object.keys(params)) {
    if (!used.has(key)) {
      throw new Error(`Paramètre « ${key} » inconnu pour la route « ${name} »`);
    }
  }

  return `/${parts.join('/')}${buildQuery(query)}`;
};
