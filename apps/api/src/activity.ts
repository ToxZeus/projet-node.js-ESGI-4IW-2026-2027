import type { Controller, EventChannel, ServerEvent } from '@projet/framework';
import { events, from, HttpError } from '@projet/framework';
import { canReadJourney, parseId, resolveOptionalUser } from './access.ts';
import type { Visibility } from './config.ts';
import { kernel } from './kernel.ts';

interface JourneyRow {
  author_id: string;
  visibility: Visibility;
}

const listeners = new Map<number, Set<EventChannel>>();

export const journeyActivity: Controller = async (ctx) => {
  const user = resolveOptionalUser(ctx);
  const journeyId = parseId(ctx.params.id, 'Carnet introuvable');
  const journey = await from<JourneyRow>('journeys')
    .select('author_id', 'visibility')
    .where('id', '=', journeyId)
    .first(kernel.db);
  if (journey === null || !canReadJourney(user, Number(journey.author_id), journey.visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  return events((channel) => {
    const channels = listeners.get(journeyId) ?? new Set<EventChannel>();
    channels.add(channel);
    listeners.set(journeyId, channels);

    return () => {
      channels.delete(channel);
      if (channels.size === 0) {
        listeners.delete(journeyId);
      }
    };
  });
};

export const publishActivity = (journeyId: number, event: ServerEvent): void => {
  for (const channel of listeners.get(journeyId) ?? []) {
    channel.send(event);
  }
};
