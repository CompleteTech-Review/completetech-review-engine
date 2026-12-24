-- Existing append-only observations are retained; only future posting is disabled.
DROP TRIGGER developer_mock_usage_after_receipt ON review_execution_evidence;
DROP FUNCTION post_developer_mock_usage();
