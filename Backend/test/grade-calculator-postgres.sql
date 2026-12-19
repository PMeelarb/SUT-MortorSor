-- Run with psql only against a new disposable local database named grade_calculator_test.
\set ON_ERROR_STOP on
DO $$
BEGIN
    IF current_database() <> 'grade_calculator_test' THEN
        RAISE EXCEPTION 'Use a disposable local database named grade_calculator_test';
    END IF;
END;
$$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb;
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (auth.jwt()->>'sub')::uuid;
$$;
GRANT USAGE ON SCHEMA auth TO authenticated;

\ir ../migrations/001_grade_calculator.sql

INSERT INTO auth.users VALUES ('10100000-0000-4000-a000-000000000001'), ('10100000-0000-4000-a000-000000000002');

SET ROLE authenticated;
SET request.jwt.claims = '{"sub":"10100000-0000-4000-a000-000000000001","is_anonymous":false}';

DO $$
DECLARE
    entry jsonb := '{"academicYear":2569,"semester":1,"courseId":"101","courseCode":"TEST101",
        "courseName":"Fixture","catalogCredits":3,"manualCredits":null,
        "source":{"provider":"oracle","table":"EXP_COURSE"},"actualGrade":"C","predictedGrade":"B+"}';
    retake jsonb := entry || '{"semester":2,"catalogCredits":null,"manualCredits":2.5,"actualGrade":"A","predictedGrade":null}';
    row_count integer;
BEGIN
    IF public.read_grade_calculation() <> '{"revision":0,"admissionYear":null,"entries":[]}'::jsonb THEN
        RAISE EXCEPTION 'Expected an empty new account';
    END IF;
    IF public.write_grade_calculation(0, 2566, jsonb_build_array(entry, retake)) <> 1 THEN
        RAISE EXCEPTION 'Initial save failed';
    END IF;
    IF public.read_grade_calculation() <> jsonb_build_object(
        'revision', 1, 'admissionYear', 2566, 'entries', jsonb_build_array(entry, retake)
    ) THEN
        RAISE EXCEPTION 'Snapshot round trip was not exact';
    END IF;
    BEGIN
        PERFORM public.write_grade_calculation(0, NULL, '[]'::jsonb);
        RAISE EXCEPTION 'Stale initial save succeeded';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN
        NULL;
    END;
    BEGIN
        PERFORM public.write_grade_calculation(1, 2566, jsonb_build_array(entry, entry || '{"courseId":"102"}'));
        RAISE EXCEPTION 'Duplicate course code was accepted';
    EXCEPTION WHEN unique_violation THEN
        NULL;
    END;
    IF public.read_grade_calculation()->>'revision' <> '1' OR (SELECT count(*) FROM public.grade_course_entries) <> 2 THEN
        RAISE EXCEPTION 'Failed save modified existing grades';
    END IF;
    IF public.write_grade_calculation(1, 2566, jsonb_build_array(retake)) <> 2 THEN
        RAISE EXCEPTION 'Removing one attempt failed';
    END IF;
    UPDATE public.grade_course_entries SET user_id = '10100000-0000-4000-a000-000000000001';
    GET DIAGNOSTICS row_count = ROW_COUNT;
    IF row_count <> 1 THEN
        RAISE EXCEPTION 'Unexpected row count after removal';
    END IF;
END;
$$;

SET request.jwt.claims = '{"sub":"10100000-0000-4000-a000-000000000002","is_anonymous":false}';
DO $$
BEGIN
    IF (SELECT count(*) FROM public.grade_calculations) <> 0
        OR (SELECT count(*) FROM public.grade_course_entries) <> 0
        OR public.read_grade_calculation()->>'revision' <> '0' THEN
        RAISE EXCEPTION 'Cross-account read succeeded';
    END IF;
    DELETE FROM public.grade_course_entries WHERE user_id = '10100000-0000-4000-a000-000000000001';
    IF FOUND THEN RAISE EXCEPTION 'Cross-account delete succeeded'; END IF;
    UPDATE public.grade_calculations SET revision = 10 WHERE user_id = '10100000-0000-4000-a000-000000000001';
    IF FOUND THEN RAISE EXCEPTION 'Cross-account update succeeded'; END IF;
    BEGIN
        INSERT INTO public.grade_course_entries (user_id, academic_year, semester, course_id, course_code, course_name, source_provider, source_table)
        VALUES ('10100000-0000-4000-a000-000000000001', 2569, 3, '102', 'TEST102', 'Fixture', 'oracle', 'EXP_COURSE');
        RAISE EXCEPTION 'Cross-account insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    IF public.write_grade_calculation(0, 2565, '[]'::jsonb) <> 1 THEN
        RAISE EXCEPTION 'Second account cannot save its own row';
    END IF;
END;
$$;

SET request.jwt.claims = '{"sub":"10100000-0000-4000-a000-000000000001","is_anonymous":true}';
DO $$
BEGIN
    IF (SELECT count(*) FROM public.grade_course_entries) <> 0 OR public.read_grade_calculation()->>'revision' <> '0' THEN
        RAISE EXCEPTION 'Anonymous Auth user saw grades';
    END IF;
    BEGIN
        PERFORM public.write_grade_calculation(0, 2566, '[]'::jsonb);
        RAISE EXCEPTION 'Anonymous Auth user saved grades';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END;
$$;

RESET ROLE;
DO $$
BEGIN
    IF has_function_privilege('anon', 'public.read_grade_calculation()', 'EXECUTE')
        OR has_function_privilege('anon', 'public.write_grade_calculation(integer,integer,jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Public API role can execute grade functions';
    END IF;
    IF (SELECT count(*) FROM public.grade_course_entries) <> 1 THEN
        RAISE EXCEPTION 'Other account touched the saved attempt';
    END IF;
END;
$$;
