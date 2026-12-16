BEGIN;

CREATE TABLE public.grade_calculations (
    user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE DEFAULT auth.uid(),
    admission_year integer CHECK (admission_year BETWEEN 2400 AND 3000),
    revision integer NOT NULL CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.grade_course_entries (
    user_id uuid NOT NULL REFERENCES public.grade_calculations (user_id) ON DELETE CASCADE DEFAULT auth.uid(),
    academic_year integer NOT NULL CHECK (academic_year BETWEEN 2400 AND 3000),
    semester integer NOT NULL CHECK (semester BETWEEN 1 AND 3),
    course_id text NOT NULL CHECK (course_id ~ '^(0|[1-9][0-9]{0,39})$'),
    course_code text NOT NULL CHECK (course_code !~ '[[:space:][:cntrl:]]' AND length(course_code) BETWEEN 1 AND 80),
    course_name text NOT NULL CHECK (length(btrim(course_name)) BETWEEN 1 AND 500),
    catalog_credits numeric CHECK (catalog_credits BETWEEN 0 AND 999.999 AND scale(catalog_credits) <= 3),
    manual_credits numeric CHECK (manual_credits BETWEEN 0 AND 999.999 AND scale(manual_credits) <= 3),
    source_provider text NOT NULL CHECK (source_provider = 'oracle'),
    source_table text NOT NULL CHECK (source_table = 'EXP_COURSE'),
    actual_grade text CHECK (actual_grade IN ('A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F', 'S', 'U', 'W', 'I', 'M', 'X', 'P', 'O', 'V', 'ST', 'CS', 'CE', 'CT', 'CP')),
    predicted_grade text CHECK (predicted_grade IN ('A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F', 'S', 'U', 'W', 'I', 'M', 'X', 'P', 'O', 'V', 'ST', 'CS', 'CE', 'CT', 'CP')),
    CHECK (catalog_credits IS NULL OR manual_credits IS NULL),
    PRIMARY KEY (user_id, academic_year, semester, course_id),
    UNIQUE (user_id, academic_year, semester, course_code)
);

ALTER TABLE public.grade_calculations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grade_course_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY grade_calculations_owner ON public.grade_calculations
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true')
    WITH CHECK (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true');

CREATE POLICY grade_course_entries_owner ON public.grade_course_entries
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true')
    WITH CHECK (user_id = (SELECT auth.uid()) AND (SELECT auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true');

REVOKE ALL ON public.grade_calculations, public.grade_course_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.grade_calculations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.grade_course_entries TO authenticated;

CREATE FUNCTION public.read_grade_calculation()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
    SELECT coalesce((
        SELECT jsonb_build_object(
            'revision', calculation.revision,
            'admissionYear', calculation.admission_year,
            'entries', coalesce((
                SELECT jsonb_agg(jsonb_build_object(
                    'academicYear', entry.academic_year, 'semester', entry.semester,
                    'courseId', entry.course_id, 'courseCode', entry.course_code, 'courseName', entry.course_name,
                    'catalogCredits', entry.catalog_credits, 'manualCredits', entry.manual_credits,
                    'source', jsonb_build_object('provider', entry.source_provider, 'table', entry.source_table),
                    'actualGrade', entry.actual_grade, 'predictedGrade', entry.predicted_grade
                ) ORDER BY entry.academic_year, entry.semester, entry.course_code)
                FROM public.grade_course_entries AS entry WHERE entry.user_id = calculation.user_id
            ), '[]'::jsonb)
        )
        FROM public.grade_calculations AS calculation WHERE calculation.user_id = (SELECT auth.uid())
    ), '{"revision":0,"admissionYear":null,"entries":[]}'::jsonb);
$$;

CREATE FUNCTION public.write_grade_calculation(expected_revision integer, admission_year integer, course_entries jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    owner_id uuid := auth.uid();
    next_revision integer;
BEGIN
    IF owner_id IS NULL OR auth.jwt()->>'is_anonymous' = 'true' THEN
        RAISE insufficient_privilege;
    END IF;
    IF expected_revision IS NULL OR expected_revision < 0 OR expected_revision >= 2147483647
        OR jsonb_typeof(course_entries) IS DISTINCT FROM 'array' THEN
        RAISE invalid_parameter_value;
    END IF;
    IF jsonb_array_length(course_entries) > 400 THEN
        RAISE invalid_parameter_value;
    END IF;

    IF expected_revision = 0 THEN
        INSERT INTO public.grade_calculations (user_id, admission_year, revision)
        VALUES (owner_id, $2, 1)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING revision INTO next_revision;
    ELSE
        UPDATE public.grade_calculations AS calculation
        SET admission_year = $2, revision = calculation.revision + 1, updated_at = now()
        WHERE calculation.user_id = owner_id AND calculation.revision = expected_revision
        RETURNING calculation.revision INTO next_revision;
    END IF;
    IF next_revision IS NULL THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'Grade calculation revision has changed';
    END IF;

    DELETE FROM public.grade_course_entries AS saved
    WHERE saved.user_id = owner_id AND NOT EXISTS (
        SELECT 1 FROM jsonb_to_recordset(course_entries) AS entry("academicYear" integer, semester integer, "courseId" text)
        WHERE (saved.academic_year, saved.semester, saved.course_id) = (entry."academicYear", entry.semester, entry."courseId")
    );

    INSERT INTO public.grade_course_entries (
        user_id, academic_year, semester, course_id, course_code, course_name,
        catalog_credits, manual_credits, source_provider, source_table, actual_grade, predicted_grade
    )
    SELECT owner_id, entry."academicYear", entry.semester, entry."courseId", entry."courseCode", entry."courseName",
        entry."catalogCredits", entry."manualCredits", entry.source->>'provider', entry.source->>'table',
        entry."actualGrade", entry."predictedGrade"
    FROM jsonb_to_recordset(course_entries) AS entry(
        "academicYear" integer, semester integer, "courseId" text, "courseCode" text, "courseName" text,
        "catalogCredits" numeric, "manualCredits" numeric, source jsonb, "actualGrade" text, "predictedGrade" text
    )
    ON CONFLICT (user_id, academic_year, semester, course_id) DO UPDATE
    SET course_code = excluded.course_code, course_name = excluded.course_name,
        catalog_credits = excluded.catalog_credits, manual_credits = excluded.manual_credits,
        source_provider = excluded.source_provider, source_table = excluded.source_table,
        actual_grade = excluded.actual_grade, predicted_grade = excluded.predicted_grade;

    RETURN next_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.read_grade_calculation(), public.write_grade_calculation(integer, integer, jsonb)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_grade_calculation(), public.write_grade_calculation(integer, integer, jsonb)
    TO authenticated;

COMMIT;
