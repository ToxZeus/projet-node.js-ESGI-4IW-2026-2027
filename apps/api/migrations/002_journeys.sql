-- Carnets de voyage (sujet 3.2)

CREATE TABLE IF NOT EXISTS journeys (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  author_id   BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  summary     TEXT NOT NULL DEFAULT '',
  cover_path  TEXT,
  visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  -- Texte de recherche (titre + résumé) interrogé avec ILIKE par le Query Builder.
  search_text TEXT GENERATED ALWAYS AS (title || ' ' || summary) STORED,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS journeys_author_idx ON journeys (author_id);
CREATE INDEX IF NOT EXISTS journeys_visibility_created_idx ON journeys (visibility, created_at DESC);

CREATE OR REPLACE TRIGGER journeys_set_updated_at
  BEFORE UPDATE ON journeys
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
