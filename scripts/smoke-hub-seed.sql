-- One row in every hub table that exists, for smoke-hub-migrate.sh: a
-- migration that moves data then runs its per-row code over something.
-- Generic, so a new hub table is seeded without editing this: each NOT NULL
-- column without a default gets a value of its type, and a foreign key takes
-- the referenced table's first row; tables are retried until their parents
-- are filled. Tables listed in :empty stay empty, as production's are.
DO $$
DECLARE
  pending text[];
  left_over text[];
  tbl text;
  cols text;
  vals text;
  progress boolean;
BEGIN
  SELECT array_agg(table_name::text) INTO pending FROM information_schema.tables
   WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     AND table_name NOT IN ('schema_migrations', 'ar_internal_metadata')
     AND table_name <> ALL (string_to_array(current_setting('smoke.empty'), ','));
  LOOP
    EXIT WHEN pending IS NULL OR cardinality(pending) = 0;
    progress := false;
    left_over := '{}';
    FOREACH tbl IN ARRAY pending LOOP
      SELECT string_agg(quote_ident(c.column_name), ', '),
             string_agg(CASE
               WHEN fk.ref IS NOT NULL THEN format('(SELECT min(id) FROM %I)', fk.ref)
               WHEN c.data_type IN ('integer', 'bigint', 'smallint', 'numeric') THEN '1'
               WHEN c.data_type = 'boolean' THEN 'true'
               WHEN c.data_type = 'date' THEN 'current_date'
               WHEN c.data_type LIKE 'timestamp%' THEN 'now()'
               WHEN c.data_type IN ('json', 'jsonb') THEN '''{}'''
               ELSE quote_literal('smoke-' || c.column_name) END, ', ')
        INTO cols, vals
        FROM information_schema.columns c
        LEFT JOIN (SELECT kcu.column_name, ccu.table_name AS ref
                     FROM information_schema.table_constraints tc
                     JOIN information_schema.key_column_usage kcu USING (constraint_name, table_schema)
                     JOIN information_schema.constraint_column_usage ccu USING (constraint_name, table_schema)
                    WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name = tbl) fk
          ON fk.column_name = c.column_name
       WHERE c.table_schema = 'public' AND c.table_name = tbl
         AND c.is_nullable = 'NO' AND c.column_default IS NULL;
      BEGIN
        IF cols IS NULL THEN
          EXECUTE format('INSERT INTO %I DEFAULT VALUES', tbl);
        ELSE
          EXECUTE format('INSERT INTO %I (%s) VALUES (%s)', tbl, cols, vals);
        END IF;
        progress := true;
      EXCEPTION WHEN not_null_violation OR foreign_key_violation THEN
        left_over := left_over || tbl;
      END;
    END LOOP;
    IF NOT progress THEN
      RAISE EXCEPTION 'smoke-hub-seed: cannot seed %', left_over;
    END IF;
    pending := left_over;
  END LOOP;
END $$;
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1;
