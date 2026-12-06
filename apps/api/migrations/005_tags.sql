-- Tags des carnets (forme détaillée v2, sujet 3.3)

CREATE TABLE IF NOT EXISTS tags (
  id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS journey_tags (
  journey_id BIGINT NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
  tag_id     BIGINT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
  PRIMARY KEY (journey_id, tag_id)
);

CREATE INDEX IF NOT EXISTS journey_tags_tag_idx ON journey_tags (tag_id);
