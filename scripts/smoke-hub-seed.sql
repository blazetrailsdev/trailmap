-- One row in every hub table that exists, for smoke-hub-migrate.sh: a
-- migration that moves data then runs its per-row code over something.
-- Generic, so a new hub table of ordinary columns needs no edit: each NOT NULL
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
               WHEN fk.ref IS NOT NULL THEN format('(SELECT min(%I) FROM %I)', fk.ref_column, fk.ref)
               WHEN c.data_type IN ('integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision') THEN '1'
               WHEN c.data_type = 'uuid' THEN 'gen_random_uuid()'
               WHEN c.data_type IN ('inet', 'cidr') THEN '''127.0.0.1'''
               WHEN c.data_type = 'ARRAY' THEN '''{}'''
               WHEN c.data_type = 'USER-DEFINED' THEN
                 format('(enum_range(NULL::%I.%I))[1]', c.udt_schema, c.udt_name)
               WHEN c.data_type = 'boolean' THEN 'true'
               WHEN c.data_type = 'date' THEN 'current_date'
               WHEN c.data_type LIKE 'timestamp%' THEN 'now()'
               WHEN c.data_type IN ('json', 'jsonb') THEN '''{}'''
               ELSE quote_literal('smoke-' || c.column_name) END, ', ')
        INTO cols, vals
        FROM information_schema.columns c
        LEFT JOIN (SELECT DISTINCT ON (kcu.column_name) kcu.column_name, ccu.table_name AS ref, ccu.column_name AS ref_column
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
      -- A parent not seeded yet: its key is NULL (a NOT NULL FK) or absent.
      EXCEPTION WHEN not_null_violation OR foreign_key_violation THEN
        left_over := left_over || tbl;
      -- A type or constraint this seeder cannot satisfy: name it, not a bare
      -- SQL error, so the next table's author knows what to add here.
      WHEN invalid_text_representation OR datatype_mismatch OR unique_violation
        OR check_violation OR undefined_object THEN
        RAISE EXCEPTION 'smoke-hub-seed: cannot seed % (%): add its column type or constraint to scripts/smoke-hub-seed.sql',
          tbl, SQLERRM;
      END;
    END LOOP;
    IF NOT progress THEN
      RAISE EXCEPTION 'smoke-hub-seed: cannot seed %', left_over;
    END IF;
    pending := left_over;
  END LOOP;
END $$;
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1;
