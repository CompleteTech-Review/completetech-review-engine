LOCK TABLE review_workflow_handoffs, webhook_workflow_receipts, webhook_outbox IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_workflow_handoffs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_workflow_receipts NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM review_workflow_handoffs) OR EXISTS (SELECT 1 FROM webhook_workflow_receipts) THEN
    RAISE EXCEPTION 'retained workflow handoffs prevent downgrade' USING ERRCODE='23514';
  END IF;
END $$;
ALTER TABLE review_workflow_handoffs FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_workflow_receipts FORCE ROW LEVEL SECURITY;
DROP TABLE webhook_workflow_receipts;
DROP TABLE review_workflow_handoffs;
ALTER TABLE review_runs DROP CONSTRAINT review_runs_workflow_handoff_identity;
DROP FUNCTION webhook_workflow_receipt_immutable_guard(), workflow_handoff_attempt_clock(), workflow_handoff_immutable_guard();
DROP TRIGGER webhook_consumer_route_sync ON webhook_outbox;
DROP FUNCTION webhook_consumer_route_sync();
DROP TABLE webhook_consumer_routes;
ALTER TABLE webhook_outbox DROP CONSTRAINT webhook_outbox_consumer_identity;
