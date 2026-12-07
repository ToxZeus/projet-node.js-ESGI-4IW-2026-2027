-- Service des images (2.12) : une couverture ou une photo est retrouvée par son nom de fichier
-- pour vérifier que son carnet est lisible par l'appelant.

CREATE INDEX IF NOT EXISTS journeys_cover_path_idx ON journeys (cover_path) WHERE cover_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS steps_photo_path_idx ON steps (photo_path) WHERE photo_path IS NOT NULL;
