import { afterEach, describe, expect, it } from 'vitest';
import { json } from '../../src/http/response.ts';
import { Route } from '../../src/routing/routes.ts';

const ok = () => json({});

describe('Route.url', () => {
  afterEach(() => {
    Route.clear();
  });

  it('génère l’URL d’une route statique, version incluse', () => {
    Route.get('/users', ok).name('users.index');

    expect(Route.url('users.index')).toBe('/v1/users');
  });

  it('remplace les paramètres, nombres compris', () => {
    Route.get('/users/{userId}/articles/{articleId}', ok).name('articles.show');

    expect(Route.url('articles.show', { userId: 7, articleId: 'premier' })).toBe('/v1/users/7/articles/premier');
  });

  it('utilise le nom final calculé par les groupes et la version du groupe', () => {
    Route.group({ version: 'v2', name: 'v2.', prefix: '/journeys' }, () => {
      Route.get('/{id}', ok).name('journeys.show');
    });

    expect(Route.url('v2.journeys.show', { id: 3 })).toBe('/v2/journeys/3');
  });

  it('garde l’extension fixe après le paramètre', () => {
    Route.get('/exports/{nom}.json', ok).name('exports.show');

    expect(Route.url('exports.show', { nom: 'rapport' })).toBe('/v1/exports/rapport.json');
  });

  it.each([
    ['un séparateur', 'a/b'],
    ['un point d’interrogation', 'quoi?'],
    ['un espace', 'mon voyage'],
    ['un dièse et un pourcent', '#1 à 100%'],
  ])('garde une valeur contenant %s dans un seul segment, résolu à l’identique', (_label, value) => {
    Route.get('/tags/{tag}', ok).name('tags.show');

    const url = Route.url('tags.show', { tag: value });
    const match = Route.find('GET', url);

    expect(url.split('/')).toHaveLength(4);
    expect(match.route?.name).toBe('tags.show');
    expect(match.params).toEqual({ tag: value });
  });

  it('garde les séparateurs d’une fin de chemin et encode chaque morceau', () => {
    Route.get('/files/{path*}', ok).name('files.show');

    const url = Route.url('files.show', { path: 'covers/mon voyage?.png' });

    expect(url).toBe('/v1/files/covers/mon%20voyage%3F.png');
    expect(Route.find('GET', url).params).toEqual({ path: 'covers/mon voyage?.png' });
  });

  it('ajoute les paramètres de requête', () => {
    Route.get('/journeys', ok).name('journeys.index');

    expect(Route.url('journeys.index', {}, { page: 2, recherche: 'mer & montagne', public: true })).toBe(
      '/v1/journeys?page=2&recherche=mer+%26+montagne&public=true',
    );
    expect(Route.url('journeys.index', {}, {})).toBe('/v1/journeys');
  });

  it('génère la racine d’une version', () => {
    Route.get('/', ok).name('accueil');

    expect(Route.url('accueil')).toBe('/v1');
  });

  describe('erreurs explicites', () => {
    it('refuse un nom de route inconnu en le nommant', () => {
      expect(() => Route.url('inconnue')).toThrow('Route inconnue : inconnue');
    });

    it('nomme la route et le paramètre manquant', () => {
      Route.get('/users/{id}', ok).name('users.show');

      expect(() => Route.url('users.show')).toThrow('Paramètre « id » manquant pour la route « users.show »');
    });

    it('refuse un paramètre vide', () => {
      Route.get('/users/{id}', ok).name('users.show');

      expect(() => Route.url('users.show', { id: '' })).toThrow('Paramètre « id » vide pour la route « users.show »');
    });

    it('refuse un paramètre inconnu (faute de frappe)', () => {
      Route.get('/users/{id}', ok).name('users.show');

      expect(() => Route.url('users.show', { id: 1, idd: 2 })).toThrow('Paramètre « idd » inconnu pour la route « users.show »');
    });

    it('refuse une fin de chemin avec un segment vide', () => {
      Route.get('/files/{path*}', ok).name('files.show');

      expect(() => Route.url('files.show', { path: 'covers//a.png' })).toThrow(
        'Paramètre « path » invalide pour la route « files.show » : segment vide',
      );
      expect(() => Route.url('files.show', { path: '' })).toThrow('segment vide');
    });
  });
});
