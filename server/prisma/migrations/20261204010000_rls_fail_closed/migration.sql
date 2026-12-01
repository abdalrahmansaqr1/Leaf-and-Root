-- Row-level security fails CLOSED (finding W1). Until now an unset `app.rls` meant "no RLS": any query
-- outside the API's per-request transaction (a guard, a script, a future job, a missing interceptor)
-- saw and could write every user's rows. Now the context must be explicit:
--   app.rls = 'on'      a user request; per-user rows only for app.user_id (empty = anonymous)
--   app.rls = 'system'  a trusted server path (admin and auth routes, guards, rate limiter); the
--                       former "RLS off" behaviour, now opt-in (PrismaService.runAsSystem)
--   anything else       private rows are invisible and writes are refused
-- Both functions keep their names and signatures, so every existing policy picks up the new meaning.
-- Tables whose policies are USING (true) for reads (User, Post, Comment, PostLike, Category, Product)
-- stay readable without context, as before; their writes now require a context too.

CREATE OR REPLACE FUNCTION "app_rls_off"() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.rls', true), '') = 'system' $$;
COMMENT ON FUNCTION "app_rls_off"() IS
  'True only in an explicit trusted context (app.rls = ''system''). Unset context is NOT trusted.';

CREATE OR REPLACE FUNCTION "app_rls_allows"(owner uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT CASE coalesce(current_setting('app.rls', true), '')
      WHEN 'system' THEN true
      WHEN 'on' THEN owner::text = coalesce(current_setting('app.user_id', true), '')
      ELSE false
    END
  $$;
COMMENT ON FUNCTION "app_rls_allows"(uuid) IS
  'Owner check for per-user rows: system context, or app.rls = ''on'' with app.user_id = owner. Unset context denies.';
