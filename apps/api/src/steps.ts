import { join } from 'node:path';
import type { Controller, DatabaseClient } from '@projet/framework';
import { defaultValue, from, HttpError, insertInto, integer, json, object, optional, string, updateTable, upload, validate } from '@projet/framework';
import { currentUserId, parseId } from './access.ts';
import { publishActivity } from './activity.ts';
import { config, uploadFolders } from './config.ts';
import { acceptForm, formatDate, formInteger, isoDate, pickFile } from './form.ts';
import { lockOwnedJourney, parseJourneyId } from './journeys.ts';
import { kernel } from './kernel.ts';
import { photoUrl } from './media.ts';

interface StepRow {
  id: string;
  title: string;
  description: string;
  photo_path: string | null;
  position: number;
  step_date: Date | string;
  created_at: Date | string;
}

const STEP_COLUMNS = ['id', 'title', 'description', 'photo_path', 'position', 'step_date', 'created_at'] as const;

const photosDir = join(config.uploadDir, uploadFolders.photos);

const addStepSchema = object({
  title: string({ min: 1, max: 200, pattern: /\S/ }),
  description: defaultValue(string({ max: 5000 }), ''),
  stepDate: isoDate(),
  // Absente : l'étape est ajoutée à la fin. Au-delà de la fin : ramenée à la fin.
  position: optional(formInteger(integer({ min: 0 }))),
});

const moveStepSchema = object({
  position: integer({ min: 0 }),
});

// Photo : champ « photo » d'un formulaire multipart, facultatif. Sans photo, le corps peut être du JSON.
export const photoUpload = acceptForm(
  upload({ dir: photosDir, maxBytes: config.uploadMaxBytes, allowedTypes: config.uploadAllowedTypes, maxFiles: 1 }),
);

const toStep = (row: StepRow) => {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    photoUrl: photoUrl(row.photo_path),
    position: row.position,
    stepDate: formatDate(row.step_date),
    createdAt: row.created_at,
  };
};

// Ordre des étapes après avoir placé `movedId` à l'index `target`, ramené à la fin de la liste s'il la dépasse.
// Fonction pure : les écritures en base sont faites à partir de son résultat.
export const placeAt = (ids: readonly number[], movedId: number, target: number): number[] => {
  const others = ids.filter((id) => id !== movedId);
  const index = Math.min(target, others.length);
  return [...others.slice(0, index), movedId, ...others.slice(index)];
};

const listSteps = (client: DatabaseClient, journeyId: number): Promise<StepRow[]> => {
  return from<StepRow>('steps')
    .select(...STEP_COLUMNS)
    .where('journey_id', '=', journeyId)
    .orderBy('position', 'ASC', ['position'])
    .execute(client);
};

// Donne à chaque étape la position voulue, en n'écrivant que celles qui changent.
// La contrainte d'unicité (carnet, position) est différée au COMMIT : deux étapes peuvent partager
// une position le temps de la transaction, par exemple pendant un échange.
const savePositions = async (client: DatabaseClient, steps: StepRow[], targets: Map<number, number>): Promise<void> => {
  for (const step of steps) {
    const id = Number(step.id);
    const position = targets.get(id);
    if (position !== undefined && position !== step.position) {
      await updateTable('steps', { position }).where('id', '=', id).execute(client);
    }
  }
};

// Les étapes d'un carnet sont numérotées 0, 1, 2... sans trou : insérer à la position p décale d'un cran
// celles qui étaient à p ou après.
export const addStep: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const journeyId = parseJourneyId(ctx.params.id);
  const data = validate(addStepSchema, ctx.body);
  const photo = pickFile(ctx.files, 'photo');

  const step = await kernel.db.transaction(async (client) => {
    await lockOwnedJourney(client, journeyId, userId);
    const steps = await listSteps(client, journeyId);
    const ids = steps.map((existing) => Number(existing.id));
    const position = Math.min(data.position ?? ids.length, ids.length);

    // Les étapes à partir de `position` reculent d'une place pour libérer celle de la nouvelle.
    await savePositions(client, steps, new Map(ids.map((id, index) => [id, index < position ? index : index + 1])));

    const [created] = await insertInto<StepRow>('steps', {
      journey_id: journeyId,
      title: data.title.trim(),
      description: data.description.trim(),
      photo_path: photo?.filename ?? null,
      position,
      step_date: data.stepDate,
    })
      .returning(...STEP_COLUMNS)
      .execute(client);
    return created;
  });

  publishActivity(journeyId, { event: 'step.created', data: toStep(step) });
  return json(toStep(step), 201);
};

export const moveStep: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const journeyId = parseJourneyId(ctx.params.id);
  const stepId = parseId(ctx.params.stepId, 'Étape introuvable');
  const data = validate(moveStepSchema, ctx.body);

  const steps = await kernel.db.transaction(async (client) => {
    await lockOwnedJourney(client, journeyId, userId);
    const current = await listSteps(client, journeyId);
    const ids = current.map((step) => Number(step.id));
    if (!ids.includes(stepId)) {
      throw new HttpError(404, 'NOT_FOUND', 'Étape introuvable');
    }
    const order = placeAt(ids, stepId, data.position);
    await savePositions(client, current, new Map(order.map((id, index) => [id, index])));
    return listSteps(client, journeyId);
  });

  return json({ data: steps.map(toStep) });
};
