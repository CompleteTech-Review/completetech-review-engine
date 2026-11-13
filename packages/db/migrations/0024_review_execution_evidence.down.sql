-- Destructive rollback removes execution receipts; archive them before rollback.
DROP TABLE review_execution_evidence;
DROP FUNCTION prevent_review_execution_evidence_mutation();
