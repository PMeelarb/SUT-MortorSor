-- Migration 001. PostgreSQL 15+ / Supabase. Test in a fresh isolated cluster first.
-- Apply with stop-on-error as the dedicated migration owner. All DDL and the version
-- record roll back together if a statement fails. An existing schema or role is
-- a conflict to review, never a reason to adopt its objects or permissions.
-- After success, record subsequent changes in new numbered migrations. Do not
-- drop academic or the reader role to recover a deployment with stored data.
-- The outer BEGIN/COMMIT is for SQL Editor and psql. See README.md before packaging for Supabase CLI.
begin;
set local search_path = pg_catalog;

do $migration$
begin
    if exists (select from pg_catalog.pg_namespace where nspname = 'academic') then
        raise exception 'Schema academic already exists. Check academic.migration_history before applying another version.'
            using errcode = '42P06';
    end if;
    if exists (select from pg_catalog.pg_roles where rolname = 'academic_mirror_reader') then
        raise exception 'Role academic_mirror_reader already exists in this cluster. Verify its ownership and memberships.'
            using errcode = '42710';
    end if;
end;
$migration$;

create role academic_mirror_reader nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create schema academic;
revoke all on schema academic from public, anon, authenticated, service_role;

create table academic.migration_history (
    version text primary key,
    applied_at timestamptz not null default current_timestamp,
    applied_by name not null default current_user
);

create table academic.import_batches (
    id bigint generated always as identity primary key,
    source_kind text not null check (source_kind = 'oracle_exp'),
    source_owner text not null check (source_owner ~ '^[A-Z][A-Z0-9_$#]*$'),
    scope text not null check (scope = 'undergraduate'),
    -- Hash of the canonical source rows and contract version, excluding timestamps.
    content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
    source_metadata jsonb not null check (jsonb_typeof(source_metadata) = 'object'),
    audit_summary jsonb not null check (jsonb_typeof(audit_summary) = 'object'),
    extracted_at timestamptz not null,
    imported_at timestamptz not null default now(),
    published_at timestamptz,
    status text not null default 'staged' check (status in ('staged', 'published', 'archived')),
    check ((status = 'staged') = (published_at is null)),
    unique (source_kind, source_owner, scope, content_sha256)
);

-- A new full snapshot will replace the active one in one transaction.
create unique index academic_one_published_snapshot
    on academic.import_batches (source_kind, scope) where status = 'published';

create table academic.faculties (
    batch_id bigint not null references academic.import_batches (id),
    oracle_faculty_id text not null check (oracle_faculty_id ~ '^(0|[1-9][0-9]*)$'),
    name text check (btrim(name) <> ''),
    primary key (batch_id, oracle_faculty_id)
);

create table academic.programs (
    batch_id bigint not null references academic.import_batches (id),
    oracle_program_id text not null check (oracle_program_id ~ '^(0|[1-9][0-9]*)$'),
    oracle_faculty_id text not null,
    name text check (btrim(name) <> ''),
    curriculum_year smallint check (curriculum_year between 2400 and 2999),
    primary key (batch_id, oracle_program_id),
    foreign key (batch_id, oracle_faculty_id) references academic.faculties (batch_id, oracle_faculty_id)
);

create index academic_program_faculty_year on academic.programs (batch_id, oracle_faculty_id, curriculum_year);

create table academic.courses (
    batch_id bigint not null references academic.import_batches (id),
    oracle_course_id text not null check (oracle_course_id ~ '^(0|[1-9][0-9]*)$'),
    code text check (btrim(code) <> ''),
    name_th text check (btrim(name_th) <> ''),
    name_en text check (btrim(name_en) <> ''),
    source_course_unit text,
    credits numeric check (credits >= 0 and credits < 'Infinity'::numeric),
    primary key (batch_id, oracle_course_id)
);

-- Course codes may be reused across revisions. Oracle COURSEID is the identity.
create index academic_course_code on academic.courses (batch_id, code);

create table academic.study_plans (
    batch_id bigint not null references academic.import_batches (id),
    oracle_program_id text not null,
    year_level smallint not null check (year_level > 0),
    semester smallint not null check (semester between 1 and 3),
    -- Retain the raw Oracle ID and source multiplicity even when the catalog has no matching course.
    source_course_id text not null check (source_course_id ~ '^(0|[1-9][0-9]*)$'),
    oracle_course_id text,
    course_status text not null check (course_status in ('resolved', 'missing_course', 'incomplete_course')),
    source_row_count integer not null check (source_row_count > 0),
    primary key (batch_id, oracle_program_id, year_level, semester, source_course_id),
    foreign key (batch_id, oracle_program_id) references academic.programs (batch_id, oracle_program_id),
    foreign key (batch_id, oracle_course_id) references academic.courses (batch_id, oracle_course_id),
    check (oracle_course_id is null or oracle_course_id = source_course_id),
    check ((course_status = 'missing_course') = (oracle_course_id is null))
);

create table academic.curriculum_conditions (
    batch_id bigint not null references academic.import_batches (id),
    oracle_program_id text not null,
    oracle_condition_id text not null check (btrim(oracle_condition_id) <> ''),
    description_th text,
    description_en text,
    credit_total numeric check (credit_total >= 0 and credit_total < 'Infinity'::numeric),
    condition_type text,
    primary key (batch_id, oracle_program_id, oracle_condition_id),
    foreign key (batch_id, oracle_program_id) references academic.programs (batch_id, oracle_program_id)
);

create table academic.program_courses (
    batch_id bigint not null references academic.import_batches (id),
    oracle_program_id text not null,
    oracle_condition_id text not null,
    oracle_course_id text not null,
    source_row_count integer not null check (source_row_count > 0),
    primary key (batch_id, oracle_program_id, oracle_condition_id, oracle_course_id),
    foreign key (batch_id, oracle_program_id, oracle_condition_id)
        references academic.curriculum_conditions (batch_id, oracle_program_id, oracle_condition_id),
    foreign key (batch_id, oracle_course_id) references academic.courses (batch_id, oracle_course_id)
);

create table academic.offerings (
    batch_id bigint not null references academic.import_batches (id),
    oracle_class_id text not null check (oracle_class_id ~ '^(0|[1-9][0-9]*)$'),
    oracle_course_id text not null,
    academic_year smallint not null check (academic_year between 2400 and 2999),
    -- Oracle term 0 is outside the supported study terms. Audit exclusions at the source.
    semester smallint not null check (semester between 1 and 3),
    section text check (btrim(section) <> ''),
    oracle_level_id text not null check (oracle_level_id = '1'),
    primary key (batch_id, oracle_class_id),
    foreign key (batch_id, oracle_course_id) references academic.courses (batch_id, oracle_course_id)
);

create index academic_offering_term on academic.offerings (batch_id, academic_year, semester, oracle_course_id);
create index academic_offering_course on academic.offerings (batch_id, oracle_course_id, academic_year, semester);

create table academic.meetings (
    batch_id bigint not null references academic.import_batches (id),
    oracle_class_id text not null,
    -- EXP_CLASSTIMETABLE has no established row ID. Hash the raw tuple.
    source_row_sha256 text not null check (source_row_sha256 ~ '^[a-f0-9]{64}$'),
    source_weekday text,
    source_slot_from text,
    source_slot_to text,
    iso_weekday smallint check (iso_weekday between 1 and 7),
    start_minute smallint check (start_minute between 0 and 1439),
    end_minute smallint check (end_minute between 1 and 1440),
    timing_status text not null check (timing_status in ('verified', 'incomplete')),
    source_row_count integer not null check (source_row_count > 0),
    primary key (batch_id, oracle_class_id, source_row_sha256),
    foreign key (batch_id, oracle_class_id) references academic.offerings (batch_id, oracle_class_id),
    check (start_minute is null or end_minute is null or start_minute < end_minute),
    check ((timing_status = 'verified') =
        (iso_weekday is not null and start_minute is not null and end_minute is not null))
);

create table academic.exams (
    batch_id bigint not null references academic.import_batches (id),
    oracle_class_id text not null,
    source_row_sha256 text not null check (source_row_sha256 ~ '^[a-f0-9]{64}$'),
    exam_code text not null check (exam_code in ('M', 'F')),
    exam_date date check (isfinite(exam_date)),
    start_minute smallint check (start_minute between 0 and 1439),
    end_minute smallint check (end_minute between 1 and 1440),
    timing_status text not null check (timing_status in ('verified', 'incomplete')),
    source_row_count integer not null check (source_row_count > 0),
    primary key (batch_id, oracle_class_id, source_row_sha256),
    foreign key (batch_id, oracle_class_id) references academic.offerings (batch_id, oracle_class_id),
    check (start_minute is null or end_minute is null or start_minute < end_minute),
    check ((timing_status = 'verified') =
        (exam_date is not null and start_minute is not null and end_minute is not null))
);

-- Base tables have RLS with no reader policies or reader grants. The views use
-- their owner's access deliberately. Do not FORCE RLS or change owner/invoker
-- settings without revisiting these grants and testing the published views.
alter table academic.migration_history enable row level security;
alter table academic.import_batches enable row level security;
alter table academic.faculties enable row level security;
alter table academic.programs enable row level security;
alter table academic.courses enable row level security;
alter table academic.study_plans enable row level security;
alter table academic.curriculum_conditions enable row level security;
alter table academic.program_courses enable row level security;
alter table academic.offerings enable row level security;
alter table academic.meetings enable row level security;
alter table academic.exams enable row level security;

-- The status predicate is the view's security boundary. Child views must join it.
create view academic.published_snapshot with (security_barrier = true, security_invoker = false) as
    select id, source_kind, source_owner, scope, content_sha256, extracted_at, imported_at, published_at
    from academic.import_batches where status = 'published';

create view academic.published_faculties with (security_barrier = true, security_invoker = false) as
    select f.* from academic.faculties f join academic.published_snapshot b on b.id = f.batch_id;
create view academic.published_programs with (security_barrier = true, security_invoker = false) as
    select p.* from academic.programs p join academic.published_snapshot b on b.id = p.batch_id;
create view academic.published_courses with (security_barrier = true, security_invoker = false) as
    select c.* from academic.courses c join academic.published_snapshot b on b.id = c.batch_id;
create view academic.published_study_plans with (security_barrier = true, security_invoker = false) as
    select p.* from academic.study_plans p join academic.published_snapshot b on b.id = p.batch_id;
create view academic.published_curriculum_conditions with (security_barrier = true, security_invoker = false) as
    select c.* from academic.curriculum_conditions c join academic.published_snapshot b on b.id = c.batch_id;
create view academic.published_program_courses with (security_barrier = true, security_invoker = false) as
    select p.* from academic.program_courses p join academic.published_snapshot b on b.id = p.batch_id;
create view academic.published_offerings with (security_barrier = true, security_invoker = false) as
    select o.* from academic.offerings o join academic.published_snapshot b on b.id = o.batch_id;
create view academic.published_meetings with (security_barrier = true, security_invoker = false) as
    select m.* from academic.meetings m join academic.published_snapshot b on b.id = m.batch_id;
create view academic.published_exams with (security_barrier = true, security_invoker = false) as
    select e.* from academic.exams e join academic.published_snapshot b on b.id = e.batch_id;

revoke all on all tables in schema academic from public, anon, authenticated, service_role;
revoke all on all sequences in schema academic from public, anon, authenticated, service_role;
grant usage on schema academic to academic_mirror_reader;
grant select on academic.published_snapshot, academic.published_faculties, academic.published_programs,
    academic.published_courses, academic.published_study_plans, academic.published_curriculum_conditions,
    academic.published_program_courses, academic.published_offerings, academic.published_meetings,
    academic.published_exams to academic_mirror_reader;

-- A direct REVOKE does not remove privileges inherited from another role. Check
-- effective access before committing, without changing grants outside academic.
do $access$
declare
    api_role record;
    academic_oid oid := 'academic'::regnamespace;
    reader_oid oid := 'academic_mirror_reader'::regrole;
begin
    for api_role in select oid, rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role') loop
        if pg_has_role(api_role.oid, reader_oid, 'MEMBER')
            or has_schema_privilege(api_role.oid, academic_oid, 'USAGE, CREATE')
            or exists (
                select from pg_class c where c.relnamespace = academic_oid and
                    case
                        when c.relkind = 'S' then has_sequence_privilege(api_role.oid, c.oid, 'USAGE, SELECT, UPDATE')
                        when c.relkind in ('r', 'v')
                            then has_table_privilege(api_role.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                            or has_any_column_privilege(api_role.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                        else false
                    end
            ) then
            raise exception 'Unexpected effective privilege on academic for role %. Review inherited grants before retrying.', api_role.rolname
                using errcode = '42501';
        end if;
    end loop;
end;
$access$;

insert into academic.migration_history (version) values ('001');

commit;

-- Provision Render separately after approval using an administrative session:
-- CREATE ROLE academic_mirror_backend LOGIN INHERIT NOSUPERUSER NOCREATEDB
--     NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- GRANT academic_mirror_reader TO academic_mirror_backend;
-- Set the login password privately, confirm CONNECT and inherited privileges,
-- then store its verified-TLS connection string only in the Render service.
-- Connect via a PostgreSQL driver, query academic.published_* and keep academic
-- outside the Supabase Data API's exposed schemas. No DDL or importer grants
-- belong on the runtime account. Confirm it cannot reach unrelated tables via
-- PUBLIC or other inherited privileges before provisioning it on a shared DB.
