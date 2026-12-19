-- This fixture is only for the isolated cluster created by academic-mirror-postgres.test.js.
\set ON_ERROR_STOP on
begin;
set local role academic_mirror_test_migrator;

do $test$
declare
    snapshot record;
begin
    if (select array_agg(version) from academic.migration_history) is distinct from array['001'] then
        raise exception 'Migration version is missing or duplicated';
    end if;
    if (select count(*) from pg_catalog.pg_constraint where connamespace = 'academic'::regnamespace and contype = 'p') <> 11
       or (select count(*) from pg_catalog.pg_constraint where connamespace = 'academic'::regnamespace
           and contype = 'f' and convalidated) <> 18 then
        raise exception 'Academic primary key or validated foreign key count is wrong';
    end if;
    if exists (
        select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'academic' and (
            (c.relkind = 'r' and not c.relrowsecurity)
            or (c.relkind = 'v' and (
                not coalesce(c.reloptions @> array['security_barrier=true','security_invoker=false'], false)
                or pg_catalog.pg_get_userbyid(c.relowner) <> current_user
            ))
        )
    ) then
        raise exception 'Academic table or view security settings are wrong';
    end if;

    insert into academic.import_batches
        (source_kind, source_owner, scope, content_sha256, source_metadata, audit_summary, extracted_at, status, published_at)
    values
        ('oracle_exp', 'FIXTURE', 'undergraduate', repeat('a', 64), '{}', '{}', now(), 'staged', null),
        ('oracle_exp', 'FIXTURE', 'undergraduate', repeat('b', 64), '{}', '{}', now(), 'published', now()),
        ('oracle_exp', 'FIXTURE', 'undergraduate', repeat('c', 64), '{}', '{}', now(), 'archived', now());

    for snapshot in select id, status from academic.import_batches loop
        insert into academic.faculties (batch_id, oracle_faculty_id, name) values (snapshot.id, '1', snapshot.status);
        insert into academic.programs (batch_id, oracle_program_id, oracle_faculty_id, curriculum_year)
            values (snapshot.id, '1', '1', 2568);
        insert into academic.courses (batch_id, oracle_course_id, code, credits) values (snapshot.id, '1', 'FIX100', 3);
        insert into academic.study_plans (batch_id, oracle_program_id, year_level, semester, source_course_id,
            oracle_course_id, course_status, source_row_count)
            values (snapshot.id, '1', 1, 1, '1', '1', 'resolved', 1),
                   (snapshot.id, '1', 1, 1, '404', null, 'missing_course', 61);
        insert into academic.curriculum_conditions (batch_id, oracle_program_id, oracle_condition_id)
            values (snapshot.id, '1', '1.');
        insert into academic.program_courses (batch_id, oracle_program_id, oracle_condition_id, oracle_course_id, source_row_count)
            values (snapshot.id, '1', '1.', '1', 1);
        insert into academic.offerings (batch_id, oracle_class_id, oracle_course_id, academic_year, semester, section, oracle_level_id)
            values (snapshot.id, '1', '1', 2569, 3, '1', '1');
        insert into academic.meetings (batch_id, oracle_class_id, source_row_sha256, iso_weekday, start_minute,
            end_minute, timing_status, source_row_count)
            values (snapshot.id, '1', repeat('d', 64), 1, 480, 720, 'verified', 1);
        insert into academic.exams (batch_id, oracle_class_id, source_row_sha256, exam_code, timing_status, source_row_count)
            values (snapshot.id, '1', repeat('e', 64), 'M', 'incomplete', 1);
    end loop;
end;
$test$;

do $test$
declare
    batch bigint := (select id from academic.import_batches where status = 'published');
    staged_batch bigint := (select id from academic.import_batches where status = 'staged');
begin
    if exists (select from pg_catalog.pg_roles where rolname = 'academic_mirror_reader'
               and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
        raise exception 'Reader role exceeds its privilege boundary';
    end if;
    begin
        insert into academic.courses (batch_id, oracle_course_id) values (batch, '1');
        raise exception 'Duplicate course identity was accepted within a snapshot';
    exception when unique_violation then null;
    end;
    insert into academic.courses (batch_id, oracle_course_id) values (staged_batch, '999');
    begin
        insert into academic.offerings (batch_id, oracle_class_id, oracle_course_id, academic_year, semester, oracle_level_id)
            values (batch, '2', '999', 2569, 1, '1');
        raise exception 'Offering pointed to a course in a different snapshot';
    exception when foreign_key_violation then null;
    end;
    begin
        update academic.courses set credits = 'NaN'::numeric where batch_id = batch;
        raise exception 'Non-finite credits were accepted';
    exception when check_violation then null;
    end;
    begin
        insert into academic.offerings (batch_id, oracle_class_id, oracle_course_id, academic_year, semester, oracle_level_id)
            values (batch, '2', '1', 2569, 0, '1');
        raise exception 'Semester 0 offering was accepted';
    exception when check_violation then null;
    end;
    begin
        update academic.study_plans set semester = 0 where batch_id = batch;
        raise exception 'Semester 0 study plan was accepted';
    exception when check_violation then null;
    end;
    begin
        update academic.study_plans set oracle_course_id = '404', course_status = 'resolved'
            where batch_id = batch and source_course_id = '404';
        raise exception 'A missing catalog course was accepted as a real course';
    exception when foreign_key_violation then null;
    end;
    begin
        update academic.study_plans set course_status = 'resolved' where batch_id = batch and source_course_id = '404';
        raise exception 'A missing catalog course was marked resolved without a reference';
    exception when check_violation then null;
    end;
    begin
        update academic.import_batches set status = 'published', published_at = now() where status = 'staged';
        raise exception 'Multiple active snapshots were accepted';
    exception when unique_violation then null;
    end;
end;
$test$;

reset role;

do $test$
declare
    active_batch bigint := (select id from academic.published_snapshot);
    role_name text;
    view_name text;
    rows_visible bigint;
begin
    if active_batch is null then raise exception 'Missing published fixture'; end if;
    foreach role_name in array array['academic_mirror_reader','academic_mirror_test_backend'] loop
        execute format('set local role %I', role_name);
        if (select array_agg(id) from academic.published_snapshot) is distinct from array[active_batch] then
            raise exception '% obtained non-public snapshot metadata', role_name;
        end if;
        for view_name in select viewname from pg_catalog.pg_views where schemaname = 'academic'
                         and viewname <> 'published_snapshot' loop
            execute format('select count(*) from academic.%I where batch_id <> $1', view_name) into rows_visible using active_batch;
            if rows_visible <> 0 then raise exception '% exposed staged or archived rows', view_name; end if;
            execute format('select count(*) from academic.%I where batch_id = $1', view_name) into rows_visible using active_batch;
            if rows_visible = 0 then raise exception '% did not read the active batch', view_name; end if;
        end loop;
        if (select sum(p.source_row_count) from academic.published_study_plans p
            left join academic.published_courses c on c.batch_id = p.batch_id and c.oracle_course_id = p.source_course_id
            where p.course_status = 'missing_course' and p.oracle_course_id is null and c.oracle_course_id is null
            and p.source_course_id = '404') is distinct from 61 then
            raise exception 'The 61 unresolved source rows did not survive publication';
        end if;
        begin
            perform * from academic.import_batches;
            raise exception '% read a base table', role_name;
        exception when insufficient_privilege then null;
        end;
        begin
            update academic.published_snapshot set extracted_at = now();
            raise exception '% wrote to an otherwise updatable view', role_name;
        exception when insufficient_privilege then null;
        end;
        begin
            delete from academic.courses;
            raise exception '% wrote a base table', role_name;
        exception when insufficient_privilege then null;
        end;
        reset role;
    end loop;

    foreach role_name in array array['anon','authenticated','service_role','academic_mirror_test_guest'] loop
        execute format('set local role %I', role_name);
        begin
            perform * from academic.published_courses;
            raise exception '% read a published view', role_name;
        exception when insufficient_privilege then null;
        end;
        begin
            delete from academic.import_batches;
            raise exception '% wrote a base table', role_name;
        exception when insufficient_privilege then null;
        end;
        reset role;
    end loop;
end;
$test$;

-- If a future ACL accidentally grants base-table SELECT, RLS still denies rows.
grant select on academic.courses to academic_mirror_reader;
set local role academic_mirror_reader;
do $test$
begin
    if exists (select from academic.courses) then raise exception 'Reader bypassed base-table RLS'; end if;
    if not exists (select from academic.published_courses) then raise exception 'RLS blocked the published view'; end if;
end;
$test$;
reset role;

rollback;
