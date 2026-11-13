-- Retained uncertainty/remote acceptance is not safely reversible by dropping it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM check_publication_dispatch) THEN
    RAISE EXCEPTION 'check dispatch requires reviewed retention/export before downgrade';
  END IF;
END $$;
DROP TABLE check_publication_dispatch;
DROP FUNCTION protect_check_publication_dispatch();
