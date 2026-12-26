-- Show and search self-registered accounts by the student ID they typed at sign-up.
-- Their profile key stays U-<Auth UID>: the typed ID is not verified, so it must never
-- become a key that rules depend on. It is kept only for display and search.
-- Run once in the Supabase SQL Editor of the login project, after 003 and 004.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE;

DO $check$
DECLARE
    ensure_body text;
BEGIN
    IF to_regprocedure('profile_security.current_profile_key()') IS NULL
       OR to_regprocedure('public.ensure_self_service_profile()') IS NULL
       OR to_regclass('public.profile_directory') IS NULL THEN
        RAISE EXCEPTION 'Self-service profiles are not installed: wrong project?';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'reported_student_id') THEN
        RAISE EXCEPTION 'profiles.reported_student_id already exists: migration 005 was applied before';
    END IF;
    -- The directory must still be the three-column view this file replaces.
    IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute
        WHERE attrelid = 'public.profile_directory'::regclass AND attnum > 0 AND NOT attisdropped)
       IS DISTINCT FROM 'student_id,first_name,last_name'
       OR pg_get_viewdef('public.profile_directory'::regclass) !~ 'current_profile_key' THEN
        RAISE EXCEPTION 'profile_directory differs from the installed version; review it first';
    END IF;
    -- Replace the provisioning function only if it is still the installed version.
    SELECT prosrc INTO ensure_body FROM pg_proc WHERE oid = 'public.ensure_self_service_profile()'::regprocedure;
    IF position('INSERT INTO public.profiles (student_id, first_name, last_name, faculty, major)' IN ensure_body) = 0
       OR position('ON CONFLICT (student_id) DO NOTHING' IN ensure_body) = 0
       OR position('reported_student_id' IN ensure_body) > 0 THEN
        RAISE EXCEPTION 'ensure_self_service_profile differs from the installed version; review it first';
    END IF;
END;
$check$;

ALTER TABLE public.profiles ADD COLUMN reported_student_id text
    CONSTRAINT profiles_reported_student_id_format CHECK (reported_student_id ~ '^[A-Z0-9-]{1,32}$');
COMMENT ON COLUMN public.profiles.reported_student_id IS
    'Student ID typed at sign-up. Not verified: display and search only, never a key.';

-- Existing self-registered accounts: copy the ID they typed, when it is well formed.
UPDATE public.profiles p
SET reported_student_id = typed.id
FROM (
    SELECT 'U-' || upper(replace(u.id::text, '-', '')) AS profile_key,
           upper(btrim(u.raw_user_meta_data #>> '{student_profile,reported_student_id}')) AS id
    FROM auth.users u
) typed
WHERE p.student_id = typed.profile_key AND typed.id ~ '^[A-Z0-9-]{1,32}$';

-- Same function as installed, plus the typed ID for new accounts.
CREATE OR REPLACE FUNCTION public.ensure_self_service_profile()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $ensure$
DECLARE
    account_key text := profile_security.current_profile_key();
    profile_fields jsonb;
    typed_id text;
BEGIN
    IF account_key IS NULL THEN
        RAISE EXCEPTION 'A signed-in account with a valid profile identity is required' USING ERRCODE = '42501';
    END IF;
    IF account_key !~ '^U-[0-9A-F]{32}$' THEN
        RETURN account_key;
    END IF;
    IF EXISTS (SELECT 1 FROM public.profiles WHERE student_id = account_key) THEN
        RETURN account_key;
    END IF;

    SELECT u.raw_user_meta_data -> 'student_profile' INTO profile_fields
    FROM auth.users u WHERE u.id = auth.uid();
    typed_id := upper(btrim(coalesce(profile_fields ->> 'reported_student_id', '')));
    INSERT INTO public.profiles (student_id, first_name, last_name, faculty, major, reported_student_id)
    VALUES (account_key,
            left(btrim(coalesce(profile_fields ->> 'first_name', '')), 100),
            left(btrim(coalesce(profile_fields ->> 'last_name', '')), 100),
            left(btrim(coalesce(profile_fields ->> 'faculty', '')), 200),
            left(btrim(coalesce(profile_fields ->> 'major', '')), 200),
            CASE WHEN typed_id ~ '^[A-Z0-9-]{1,32}$' THEN typed_id END)
    ON CONFLICT (student_id) DO NOTHING;
    RETURN account_key;
END;
$ensure$;

-- Same rows and filter as before; the typed ID is added as the last column.
CREATE OR REPLACE VIEW public.profile_directory WITH (security_barrier = true) AS
    SELECT student_id, first_name, last_name, reported_student_id
    FROM public.profiles
    WHERE (SELECT profile_security.current_profile_key()) IS NOT NULL
      AND (student_id ~ '^[A-Z0-9-]{1,32}$' OR student_id ~ '^U-[0-9A-F]{32}$');

DO $verify$
BEGIN
    IF NOT has_column_privilege('authenticated', 'public.profile_directory', 'reported_student_id', 'SELECT')
       OR has_any_column_privilege('anon', 'public.profile_directory', 'SELECT,INSERT,UPDATE')
       OR has_column_privilege('authenticated', 'public.profiles', 'reported_student_id', 'INSERT,UPDATE')
       OR has_column_privilege('anon', 'public.profiles', 'reported_student_id', 'SELECT,INSERT,UPDATE')
       OR has_function_privilege('anon', 'public.ensure_self_service_profile()', 'EXECUTE')
       OR NOT has_function_privilege('authenticated', 'public.ensure_self_service_profile()', 'EXECUTE')
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.ensure_self_service_profile()'::regprocedure)
       OR NOT coalesce((SELECT reloptions @> ARRAY['security_barrier=true'] FROM pg_class
                        WHERE oid = 'public.profile_directory'::regclass), false) THEN
        RAISE EXCEPTION 'Unexpected privileges after migration 005; nothing was changed';
    END IF;
END;
$verify$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Read-only check after commit: how many self-registered profiles got their typed ID.
SELECT count(*) FILTER (WHERE student_id ~ '^U-') AS self_registered,
       count(reported_student_id) AS with_typed_id
FROM public.profiles;
