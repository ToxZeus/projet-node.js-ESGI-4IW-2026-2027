-- Commentaires d'un carnet (sujet 3.2), avec suppression logique (sujet 3.4)

CREATE TABLE IF NOT EXISTS comments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  journey_id BIGINT NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
  author_id  BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- NULL tant que le commentaire est visible ; renseigné à la suppression.
  deleted_at TIMESTAMPTZ
);

-- Liste paginée des commentaires visibles d'un carnet, du plus ancien au plus récent.
CREATE INDEX IF NOT EXISTS comments_journey_created_idx
  ON comments (journey_id, created_at)
  WHERE deleted_at IS NULL;
