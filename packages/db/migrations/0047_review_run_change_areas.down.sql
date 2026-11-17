-- Destructive rollback removes recorded classifications; archive them first.
DROP TABLE review_run_change_areas;
DROP FUNCTION prevent_review_run_change_area_mutation();
