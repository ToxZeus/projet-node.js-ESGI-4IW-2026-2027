// Données de démonstration : comptes, carnets, étapes avec photos et commentaires, créés par l'API publique.
//
//   npm run demo:data -- https://api.hugochichkine.com
//
// Le mot de passe des comptes de démo vient de DEMO_PASSWORD, ou est demandé au lancement : il n'est jamais
// écrit dans le dépôt, qui est public. Le script peut être relancé : les comptes existants sont réutilisés
// et un carnet déjà présent (même titre, même auteur) n'est pas recréé.
//
// En plus des cinq carnets de la démo (n° 1 à 5), le script crée les carnets du catalogue (demo-catalog.ts),
// avec des étapes datées de 2024 à 2026. L'API ne permet pas de choisir la date de création d'un carnet :
// le script écrit donc un fichier SQL qui la répartit dans le temps, à lancer sur le serveur (voir la fin).
// Les requêtes sont espacées (DEMO_THROTTLE_MS, 700 ms par défaut) pour rester sous la limite de débit.

import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { crc32, deflateSync } from 'node:zlib';
import { CATALOG } from './demo-catalog.ts';

type Rgb = readonly [number, number, number];

interface Palette {
  sky: Rgb;
  horizon: Rgb;
  ground: Rgb;
}

interface DemoUser {
  key: string;
  email: string;
  displayName: string;
}

interface DemoStep {
  title: string;
  description: string;
  stepDate: string;
  photo?: Palette;
}

interface DemoComment {
  author: string;
  content: string;
}

interface DemoJourney {
  author: string;
  title: string;
  summary: string;
  visibility: 'public' | 'private';
  tags: string[];
  cover: Palette;
  steps: DemoStep[];
  comments: DemoComment[];
}

interface Account {
  id: number;
  token: string;
}

interface ApiError {
  error?: { code?: string; message?: string; details?: unknown };
}

// Quatre carnets publics pour la démo, et un privé pour montrer qu'un autre compte reçoit 404.
const PALETTES = {
  glacier: { sky: [120, 170, 210], horizon: [225, 235, 240], ground: [70, 85, 95] },
  sunset: { sky: [250, 150, 90], horizon: [255, 215, 150], ground: [90, 55, 70] },
  ocean: { sky: [90, 175, 230], horizon: [200, 235, 250], ground: [20, 90, 140] },
  forest: { sky: [150, 200, 230], horizon: [235, 240, 220], ground: [40, 95, 60] },
  desert: { sky: [130, 185, 230], horizon: [250, 225, 180], ground: [200, 145, 85] },
  night: { sky: [25, 30, 70], horizon: [120, 90, 150], ground: [15, 20, 35] },
} as const satisfies Record<string, Palette>;

const USERS: DemoUser[] = [
  { key: 'camille', email: 'camille.demo@example.com', displayName: 'Camille (démo)' },
  { key: 'leo', email: 'leo.demo@example.com', displayName: 'Léo (démo)' },
  { key: 'ines', email: 'ines.demo@example.com', displayName: 'Inès (démo)' },
  { key: 'nora', email: 'nora.demo@example.com', displayName: 'Nora (démo)' },
  { key: 'malik', email: 'malik.demo@example.com', displayName: 'Malik (démo)' },
];

const JOURNEYS: DemoJourney[] = [
  {
    author: 'camille',
    title: "Tour d'Islande en van",
    summary: 'Dix jours sur la route circulaire, entre glaciers, cascades et sources chaudes.',
    visibility: 'public',
    tags: ['islande', 'van', 'nature'],
    cover: PALETTES.glacier,
    steps: [
      {
        title: 'Arrivée à Reykjavik',
        description: 'Récupération du van et premières courses avant de prendre la route du sud.',
        stepDate: '2026-07-02',
        photo: PALETTES.ocean,
      },
      {
        title: 'Cascade de Seljalandsfoss',
        description: 'On passe derrière la chute d’eau : prévoir un imperméable.',
        stepDate: '2026-07-03',
        photo: PALETTES.forest,
      },
      {
        title: 'Lagune glaciaire de Jökulsárlón',
        description: 'Des icebergs qui dérivent vers la mer, et quelques phoques curieux.',
        stepDate: '2026-07-05',
        photo: PALETTES.glacier,
      },
      {
        title: 'Lac Mývatn',
        description: 'Bain dans les sources chaudes en fin de journée, sous un soleil qui ne se couche pas.',
        stepDate: '2026-07-08',
      },
    ],
    comments: [
      { author: 'leo', content: 'Magnifique ! Vous avez dormi en camping ou au bord des routes ?' },
      { author: 'ines', content: 'Jökulsárlón est sur ma liste depuis des années, merci pour les photos.' },
    ],
  },
  {
    author: 'leo',
    title: 'Japon : de Tokyo à Kyoto en train',
    summary: 'Deux semaines avec le pass ferroviaire, des néons de Tokyo aux temples de Kyoto.',
    visibility: 'public',
    tags: ['japon', 'train', 'asie'],
    cover: PALETTES.sunset,
    steps: [
      {
        title: 'Shibuya et Shinjuku',
        description: 'Le grand carrefour de Shibuya à l’heure de pointe, puis un ramen à Shinjuku.',
        stepDate: '2026-04-06',
        photo: PALETTES.night,
      },
      {
        title: 'Hakone et le mont Fuji',
        description: 'Le Fuji s’est montré une heure à peine, juste assez pour la photo.',
        stepDate: '2026-04-09',
        photo: PALETTES.sunset,
      },
      {
        title: 'Kyoto, Fushimi Inari',
        description: 'Montée à l’aube pour avoir les torii presque pour nous seuls.',
        stepDate: '2026-04-12',
        photo: PALETTES.forest,
      },
    ],
    comments: [
      { author: 'camille', content: 'Le pass ferroviaire vaut le coup sur deux semaines ?' },
      { author: 'leo', content: 'Oui, rentabilisé dès le deuxième trajet en shinkansen.' },
      { author: 'ines', content: 'Fushimi Inari à l’aube, excellent conseil.' },
    ],
  },
  {
    author: 'ines',
    title: 'Lisbonne à vélo',
    summary: 'Un long week-end à pédaler le long du Tage, de Belém au Parc des Nations.',
    visibility: 'public',
    tags: ['portugal', 'vélo', 'ville'],
    cover: PALETTES.ocean,
    steps: [
      {
        title: 'Belém',
        description: 'La tour de Belém, puis les pastéis de nata encore tièdes.',
        stepDate: '2026-05-15',
        photo: PALETTES.desert,
      },
      {
        title: 'Les quais jusqu’au Parc des Nations',
        description: 'Quinze kilomètres de piste cyclable plate le long du fleuve.',
        stepDate: '2026-05-16',
      },
    ],
    comments: [{ author: 'camille', content: 'Ça a l’air plat sur les quais, mais les collines de l’Alfama ?' }],
  },
  {
    author: 'camille',
    title: 'Traversée des Alpes à pied',
    summary: 'La GTA, de Saint-Gingolph à Menton, en refuges.',
    visibility: 'public',
    tags: ['randonnée', 'montagne', 'france'],
    cover: PALETTES.forest,
    steps: [
      {
        title: 'Départ de Saint-Gingolph',
        description: 'Premier jour sur le bord du Léman, les jambes encore fraîches.',
        stepDate: '2026-08-01',
        photo: PALETTES.ocean,
      },
      {
        title: 'Col de la Vanoise',
        description: 'Des bouquetins à quelques mètres du sentier.',
        stepDate: '2026-08-10',
        photo: PALETTES.glacier,
      },
    ],
    comments: [],
  },
  {
    author: 'leo',
    title: 'Projet : Patagonie',
    summary: 'Carnet privé : idées d’itinéraire, pas encore partagé.',
    visibility: 'private',
    tags: ['patagonie', 'projet'],
    cover: PALETTES.desert,
    steps: [
      {
        title: 'Torres del Paine',
        description: 'Le circuit W en cinq jours, réserver les refuges tôt.',
        stepDate: '2027-01-10',
      },
    ],
    comments: [],
  },
];

// Carnets du catalogue. Un générateur pseudo-aléatoire à graine fixe : chaque lancement produit exactement
// les mêmes carnets, ce qui permet de relancer le script sans doublon.
interface GeneratedJourney extends DemoJourney {
  createdAt: string;
  updatedAt: string;
}

const seeded = (seed: number) => {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];
  return { next, int, pick };
};

const STEP_TEXTS = [
  (place: string) => `Arrivée à ${place} en fin de journée, juste le temps de poser les sacs.`,
  (place: string) => `${place} tôt le matin, avant l’arrivée des groupes.`,
  (place: string) => `Une journée entière à ${place}, et on aurait pu rester plus longtemps.`,
  (place: string) => `Pluie toute la matinée à ${place}, puis une éclaircie magnifique.`,
  (place: string) => `${place} : le meilleur repas du voyage, dans une petite adresse conseillée par notre hôte.`,
  (place: string) => `Longue étape pour rejoindre ${place}, mais la vue valait chaque kilomètre.`,
  (place: string) => `Départ de ${place} le cœur un peu serré.`,
];

const COMMENT_TEXTS = [
  'Superbes photos, ça donne envie de partir !',
  'Combien de temps faut-il prévoir au minimum ?',
  'On y était l’an dernier, vous avez eu plus de chance avec la météo.',
  'Merci pour les conseils, je note tout pour cet été.',
  'Quel budget pour ce voyage ?',
  'Vous avez réservé les hébergements à l’avance ?',
  'La troisième étape a l’air incroyable.',
  'Ajouté à ma liste, merci !',
  'Vous y retourneriez ?',
  'Le meilleur carnet que j’ai lu cette semaine.',
  'Vous voyagiez avec quel sac ?',
  'J’adore le format, très clair.',
];

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_START = Date.UTC(2024, 0, 8);
const LAST_START = Date.UTC(2026, 10, 1);
const LATEST_CREATION = Date.UTC(2026, 11, 10, 18);

const isoDate = (time: number): string => new Date(time).toISOString().slice(0, 10);

const generateJourneys = (): GeneratedJourney[] => {
  const random = seeded(2026);
  const palettes = Object.values(PALETTES);
  const authors = USERS.map((user) => user.key);

  // Dates de départ réparties sur près de trois ans, puis mélangées : l'ordre des identifiants n'est pas
  // celui des dates, ce qui montre que le tri par date utilise bien la date.
  const span = (LAST_START - FIRST_START) / (CATALOG.length - 1);
  const starts = CATALOG.map((_, index) => FIRST_START + Math.round(index * span) + random.int(0, 5) * DAY_MS);
  for (let index = starts.length - 1; index > 0; index--) {
    const other = random.int(0, index);
    [starts[index], starts[other]] = [starts[other], starts[index]];
  }

  return CATALOG.map((entry, index) => {
    const author = authors[(index + random.int(0, 1)) % authors.length];
    let day = starts[index];
    const steps: DemoStep[] = entry.places.map((place, position) => {
      if (position > 0) {
        day += random.int(1, 3) * DAY_MS;
      }
      return {
        title: place,
        description: random.pick(STEP_TEXTS)(place),
        stepDate: isoDate(day),
        photo: position === 0 ? random.pick(palettes) : undefined,
      };
    });

    const readers = authors.filter((key) => key !== author);
    const commentCount = random.pick([0, 0, 1, 1, 2, 2, 3, 4, 6]);
    const texts = [...COMMENT_TEXTS].sort(() => random.next() - 0.5).slice(0, commentCount);
    const comments = texts.map((content) => ({ author: random.pick(readers), content }));
    // Un carnet privé n'est lisible que par son auteur : les autres comptes ne peuvent pas le commenter.
    const visibility = index % 11 === 10 ? 'private' : 'public';

    const created = Math.min(day + random.int(2, 9) * DAY_MS + random.int(7, 22) * 60 * 60 * 1000, LATEST_CREATION);
    const updated = Math.min(created + random.int(0, 15) * DAY_MS, LATEST_CREATION + 2 * DAY_MS);

    return {
      author,
      title: entry.title,
      summary: entry.summary,
      visibility,
      tags: entry.tags,
      cover: random.pick(palettes),
      steps,
      comments: visibility === 'private' ? [] : comments,
      createdAt: new Date(created).toISOString(),
      updatedAt: new Date(updated).toISOString(),
    };
  });
};

// Requêtes SQL qui donnent aux carnets générés leur date de création, et des dates cohérentes à leurs
// étapes et commentaires. Le déclencheur qui met updated_at à now() est suspendu le temps de la transaction.
const datesSql = (rows: Array<{ id: number; createdAt: string; updatedAt: string }>): string =>
  [
    '-- Dates des carnets de démonstration générés (npm run demo:data).',
    'BEGIN;',
    'CREATE TEMP TABLE demo_dates (id BIGINT PRIMARY KEY, created TIMESTAMPTZ NOT NULL, updated TIMESTAMPTZ NOT NULL) ON COMMIT DROP;',
    'INSERT INTO demo_dates (id, created, updated) VALUES',
    rows.map((row) => `  (${row.id}, '${row.createdAt}', '${row.updatedAt}')`).join(',\n') + ';',
    'ALTER TABLE journeys DISABLE TRIGGER journeys_set_updated_at;',
    'UPDATE journeys j SET created_at = d.created, updated_at = d.updated FROM demo_dates d WHERE j.id = d.id;',
    'ALTER TABLE journeys ENABLE TRIGGER journeys_set_updated_at;',
    "UPDATE steps s SET created_at = d.created + (s.position + 1) * interval '20 minutes' FROM demo_dates d WHERE s.journey_id = d.id;",
    'WITH ordered AS (',
    '  SELECT c.id, d.created, row_number() OVER (PARTITION BY c.journey_id ORDER BY c.id) AS n',
    '  FROM comments c JOIN demo_dates d ON d.id = c.journey_id',
    ')',
    "UPDATE comments c SET created_at = o.created + o.n * interval '1 day 3 hours' FROM ordered o WHERE c.id = o.id;",
    'COMMIT;',
    '',
  ].join('\n');

// Image PNG générée sans dépendance : un ciel en dégradé, un horizon de collines et un soleil.
const createPng = (palette: Palette, width: number = 640, height: number = 360): Buffer => {
  const mix = (from: Rgb, to: Rgb, t: number): Rgb => [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ];

  const rowLength = 1 + width * 3;
  const pixels = Buffer.alloc(rowLength * height);
  const sunX = width * 0.72;
  const sunY = height * 0.32;
  const sunRadius = height * 0.11;

  for (let y = 0; y < height; y++) {
    pixels[y * rowLength] = 0; // filtre PNG « aucun » pour chaque ligne
    for (let x = 0; x < width; x++) {
      const hill = height * (0.62 + 0.06 * Math.sin(x / 70) + 0.03 * Math.sin(x / 23));
      let color: Rgb;
      if (y > hill) {
        color = mix(palette.ground, [0, 0, 0], ((y - hill) / (height - hill)) * 0.35);
      } else if (Math.hypot(x - sunX, y - sunY) < sunRadius) {
        color = mix(palette.horizon, [255, 255, 255], 0.6);
      } else {
        color = mix(palette.sky, palette.horizon, y / hill);
      }
      const offset = y * rowLength + 1 + x * 3;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
    }
  }

  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits par canal
  header[9] = 2; // couleurs RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const createClient = (baseUrl: string, throttleMs: number) => {
  // Les requêtes sont espacées pour rester sous la limite de débit de l'API (100 par minute). Si elle est
  // atteinte quand même (script relancé aussitôt), on attend le délai indiqué par Retry-After et on réessaie.
  let lastRequest = 0;
  const request = async (method: string, path: string, options: { token?: string; body?: unknown; form?: FormData } = {}) => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastRequest + throttleMs - Date.now();
      if (wait > 0) {
        await sleep(wait);
      }
      lastRequest = Date.now();
      const headers: Record<string, string> = {};
      if (options.token !== undefined) {
        headers.Authorization = `Bearer ${options.token}`;
      }
      let body: string | FormData | undefined;
      if (options.form !== undefined) {
        body = options.form;
      } else if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.body);
      }

      const response = await fetch(new URL(path, baseUrl), { method, headers, body });
      if (response.status === 429 && attempt < 5) {
        const retryAfter = Number(response.headers.get('retry-after') ?? '10');
        console.log(`  limite de débit atteinte, nouvel essai dans ${retryAfter} s`);
        await sleep(retryAfter * 1000);
        continue;
      }
      const text = await response.text();
      const data: unknown = text === '' ? null : JSON.parse(text);
      return { status: response.status, data };
    }
  };

  const expect = async (
    expected: number,
    method: string,
    path: string,
    options: { token?: string; body?: unknown; form?: FormData } = {},
  ): Promise<unknown> => {
    const { status, data } = await request(method, path, options);
    if (status !== expected) {
      const error = (data as ApiError | null)?.error;
      const details = error?.details === undefined || error.details === null ? '' : ` ${JSON.stringify(error.details)}`;
      throw new Error(`${method} ${path} : ${status} ${error?.code ?? ''} ${error?.message ?? ''}${details}`);
    }
    return data;
  };

  return { request, expect };
};

const askPassword = async (): Promise<string> => {
  const fromEnv = process.env.DEMO_PASSWORD;
  if (fromEnv !== undefined && fromEnv !== '') {
    return fromEnv;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Mot de passe des comptes de démo (8 caractères minimum) : ');
  rl.close();
  return answer;
};

const plural = (count: number, word: string): string => `${count} ${word}${count > 1 ? 's' : ''}`;

const imagePart = (palette: Palette): Blob => {
  return new Blob([new Uint8Array(createPng(palette))], { type: 'image/png' });
};

const main = async (): Promise<void> => {
  const baseUrl = process.argv[2] ?? process.env.API_URL ?? 'http://127.0.0.1:3000';
  const password = await askPassword();
  if (password.length < 8) {
    throw new Error('Le mot de passe doit contenir au moins 8 caractères');
  }

  const throttleMs = Number(process.env.DEMO_THROTTLE_MS ?? '700');
  const api = createClient(baseUrl, throttleMs);
  await api.expect(200, 'GET', '/v1/health');
  console.log(`API : ${baseUrl}\n`);

  console.log('Comptes');
  const accounts = new Map<string, Account>();
  for (const user of USERS) {
    const registered = await api.request('POST', '/v1/auth/register', {
      body: { email: user.email, password, displayName: user.displayName },
    });
    if (registered.status !== 201 && registered.status !== 409) {
      throw new Error(`Inscription de ${user.email} : ${registered.status} ${JSON.stringify(registered.data)}`);
    }
    const login = await api.request('POST', '/v1/auth/login', { body: { email: user.email, password } });
    if (login.status === 401) {
      throw new Error(`${user.email} existe déjà avec un autre mot de passe : relancez avec le mot de passe d'origine`);
    }
    if (login.status !== 200) {
      throw new Error(`Connexion de ${user.email} : ${login.status} ${JSON.stringify(login.data)}`);
    }
    const { token } = login.data as { token: string };
    const me = (await api.expect(200, 'GET', '/v1/me', { token })) as { id: number };
    accounts.set(user.key, { id: me.id, token });
    console.log(`  ${registered.status === 201 ? 'créé    ' : 'existant'} ${user.email}`);
  }

  const account = (key: string): Account => {
    const found = accounts.get(key);
    if (found === undefined) {
      throw new Error(`Compte de démo inconnu : ${key}`);
    }
    return found;
  };

  // Titres déjà présents, par auteur, toutes pages confondues (un auteur peut avoir plus de 50 carnets).
  const existingTitles = new Map<string, Map<string, number>>();
  const titlesOf = async (key: string): Promise<Map<string, number>> => {
    const cached = existingTitles.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const owner = account(key);
    const titles = new Map<string, number>();
    for (let offset = 0; ; offset += 50) {
      const page = (await api.expect(200, 'GET', `/v2/journeys?authorId=${owner.id}&limit=50&offset=${offset}`, {
        token: owner.token,
      })) as { data: Array<{ id: number; title: string }> };
      for (const item of page.data) {
        titles.set(item.title, item.id);
      }
      if (page.data.length < 50) {
        break;
      }
    }
    existingTitles.set(key, titles);
    return titles;
  };

  // Crée le carnet s'il n'existe pas encore, et renvoie son identifiant.
  const ensureJourney = async (journey: DemoJourney): Promise<{ id: number; created: boolean }> => {
    const owner = account(journey.author);
    const titles = await titlesOf(journey.author);
    const already = titles.get(journey.title);
    if (already !== undefined) {
      return { id: already, created: false };
    }

    const form = new FormData();
    form.append('title', journey.title);
    form.append('summary', journey.summary);
    form.append('visibility', journey.visibility);
    form.append('tags', journey.tags.join(', '));
    form.append('cover', imagePart(journey.cover), 'couverture.png');
    const created = (await api.expect(201, 'POST', '/v1/journeys', { token: owner.token, form })) as { id: number };

    for (const step of journey.steps) {
      const stepForm = new FormData();
      stepForm.append('title', step.title);
      stepForm.append('description', step.description);
      stepForm.append('stepDate', step.stepDate);
      if (step.photo !== undefined) {
        stepForm.append('photo', imagePart(step.photo), 'photo.png');
      }
      await api.expect(201, 'POST', `/v1/journeys/${created.id}/steps`, { token: owner.token, form: stepForm });
    }

    for (const comment of journey.comments) {
      await api.expect(201, 'POST', `/v1/journeys/${created.id}/comments`, {
        token: account(comment.author).token,
        body: { content: comment.content },
      });
    }

    titles.set(journey.title, created.id);
    return { id: created.id, created: true };
  };

  console.log('\nCarnets de la démo');
  const summary: Array<{ id: number; title: string; visibility: string; author: string }> = [];
  for (const journey of JOURNEYS) {
    const { id, created } = await ensureJourney(journey);
    summary.push({ id, title: journey.title, visibility: journey.visibility, author: journey.author });
    console.log(
      created
        ? `  créé          #${id} ${journey.title} (${plural(journey.steps.length, 'étape')}, ${plural(journey.comments.length, 'commentaire')})`
        : `  déjà présent  #${id} ${journey.title}`,
    );
  }

  const generated = generateJourneys();
  console.log(`\nCarnets du catalogue (${generated.length}, environ ${Math.ceil((generated.length * 7 * throttleMs) / 60000)} min)`);
  const dated: Array<{ id: number; createdAt: string; updatedAt: string }> = [];
  let createdCount = 0;
  for (const [index, journey] of generated.entries()) {
    const { id, created } = await ensureJourney(journey);
    dated.push({ id, createdAt: journey.createdAt, updatedAt: journey.updatedAt });
    if (created) {
      createdCount++;
    }
    console.log(
      `  ${String(index + 1).padStart(2)}/${generated.length} ${created ? 'créé        ' : 'déjà présent'} #${String(id).padEnd(4)} ${journey.visibility === 'private' ? '(privé) ' : ''}${journey.title}`,
    );
  }

  const sqlPath = process.env.DEMO_SQL ?? join(tmpdir(), 'demo-dates.sql');
  writeFileSync(sqlPath, datesSql(dated));

  const firstPublic = summary.find((item) => item.visibility === 'public');
  const privateOne = summary.find((item) => item.visibility === 'private');
  console.log('\nRésumé');
  for (const item of summary) {
    console.log(`  #${String(item.id).padEnd(4)} ${item.visibility.padEnd(7)} ${item.author.padEnd(8)} ${item.title}`);
  }
  const privateGenerated = generated.filter((journey) => journey.visibility === 'private').length;
  console.log(
    `  + ${generated.length} carnets du catalogue (${createdCount} créés maintenant, ${generated.length - privateGenerated} publics, ${privateGenerated} privés)`,
  );
  console.log('\nComptes de démo : ' + USERS.map((user) => user.email).join(', '));
  console.log(`\nDates de création des carnets du catalogue : ${sqlPath}`);
  console.log("  L'API ne permet pas de les choisir. Sur le serveur, dans le dossier du docker-compose.yml :");
  console.log('  docker compose exec -T db psql -U projet -d projet -v ON_ERROR_STOP=1 < demo-dates.sql');
  if (firstPublic !== undefined) {
    console.log('\nPour la démo :');
    console.log(`  curl ${baseUrl}/v2/journeys/${firstPublic.id}`);
    console.log(`  curl -N ${baseUrl}/v1/journeys/${firstPublic.id}/activity   # flux en direct, puis ajouter une étape`);
    if (privateOne !== undefined) {
      console.log(`  curl ${baseUrl}/v1/journeys/${privateOne.id}                # carnet privé : 404 sans le jeton de son auteur`);
    }
  }
};

main().catch((error: unknown) => {
  console.error(`\nÉchec : ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
