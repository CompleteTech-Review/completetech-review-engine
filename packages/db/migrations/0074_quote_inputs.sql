-- Retain v1 review-unit quote inputs alongside the recorded result so historical
-- calculations remain reproducible when preset depth factors change later.
-- All three columns are nullable so existing legacy rows keep unknown inputs
-- instead of fabricating historical factors.
ALTER TABLE review_unit_quotes
  ADD COLUMN additions bigint,
  ADD COLUMN deletions bigint,
  ADD COLUMN preset_depth_factor bigint,
  ADD CONSTRAINT review_unit_quotes_inputs_complete_check CHECK (
    (additions IS NULL AND deletions IS NULL AND preset_depth_factor IS NULL)
    OR (additions IS NOT NULL AND deletions IS NOT NULL AND preset_depth_factor IS NOT NULL)
  ),
  ADD CONSTRAINT review_unit_quotes_additions_check CHECK (
    additions IS NULL OR (additions >= 0 AND additions <= 9007199254740991)
  ),
  ADD CONSTRAINT review_unit_quotes_deletions_check CHECK (
    deletions IS NULL OR (deletions >= 0 AND deletions <= 9007199254740991)
  ),
  ADD CONSTRAINT review_unit_quotes_preset_depth_factor_check CHECK (
    preset_depth_factor IS NULL
    OR (preset_depth_factor >= 1 AND preset_depth_factor <= 9007199254740991)
  ),
  ADD CONSTRAINT review_unit_quotes_v1_units_match_check CHECK (
    additions IS NULL
    OR formula_version <> 'v1'
    OR (additions::numeric + deletions::numeric) * preset_depth_factor::numeric = quoted_units
  );
