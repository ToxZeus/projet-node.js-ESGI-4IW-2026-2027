-- Étapes d'un carnet (sujet 3.2)

CREATE TABLE IF NOT EXISTS steps (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  journey_id  BIGINT NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  photo_path  TEXT,
  position    INTEGER NOT NULL CHECK (position >= 0),
  step_date   DATE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Une position par carnet. Contrainte différée : le réordonnancement peut échanger
  -- des positions dans une transaction, la vérification n'a lieu qu'au COMMIT.
  CONSTRAINT steps_journey_position_unique UNIQUE (journey_id, position) DEFERRABLE INITIALLY DEFERRED
);
