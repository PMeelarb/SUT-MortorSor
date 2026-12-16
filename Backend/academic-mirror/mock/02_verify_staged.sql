-- TEST DATA. Verify staged counts and relationships without changing data.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;

do $mock$
declare
    mock_batch bigint;
    counts bigint[];
begin
    select id into strict mock_batch from academic.import_batches
    where source_kind = 'oracle_exp' and source_owner = 'MORTORSOR_TEST_ONLY' and scope = 'undergraduate'
      and content_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex')
      and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb and status = 'staged';

    select array[
        (select count(*) from academic.faculties where batch_id = mock_batch),
        (select count(*) from academic.programs where batch_id = mock_batch),
        (select count(*) from academic.courses where batch_id = mock_batch),
        (select count(*) from academic.study_plans where batch_id = mock_batch),
        (select count(*) from academic.offerings where batch_id = mock_batch),
        (select count(*) from academic.meetings where batch_id = mock_batch)
    ] into counts;
    if counts <> array[1, 1, 2, 3, 2, 3]::bigint[] then
        raise exception 'Unexpected staged mock counts (faculty/program/course/plan/offering/meeting): %', counts;
    end if;

    if (select count(*) from academic.programs p join academic.faculties f using (batch_id, oracle_faculty_id)
        where p.batch_id = mock_batch) <> 1
    or (select count(*) from academic.study_plans sp join academic.programs p using (batch_id, oracle_program_id)
        join academic.courses c using (batch_id, oracle_course_id)
        where sp.batch_id = mock_batch and sp.course_status = 'resolved') <> 2
    or (select count(*) from academic.study_plans sp where sp.batch_id = mock_batch
        and sp.source_course_id = '930099' and sp.oracle_course_id is null and sp.course_status = 'missing_course'
        and not exists (select from academic.courses c where c.batch_id = sp.batch_id and c.oracle_course_id = sp.source_course_id)) <> 1
    or (select count(distinct o.oracle_class_id) from academic.meetings m
        join academic.offerings o using (batch_id, oracle_class_id) join academic.courses c using (batch_id, oracle_course_id)
        where m.batch_id = mock_batch) <> 2 then
        raise exception 'Mock relationships do not match the seed';
    end if;

    if exists (select from academic.published_snapshot where id = mock_batch)
    or exists (select from academic.published_faculties where batch_id = mock_batch)
    or exists (select from academic.published_programs where batch_id = mock_batch)
    or exists (select from academic.published_courses where batch_id = mock_batch)
    or exists (select from academic.published_study_plans where batch_id = mock_batch)
    or exists (select from academic.published_offerings where batch_id = mock_batch)
    or exists (select from academic.published_meetings where batch_id = mock_batch) then
        raise exception 'Staged mock rows leaked into published views';
    end if;
end;
$mock$;

select id as mock_batch_id, status, audit_summary as verified_counts, true as staged_rows_hidden
from academic.import_batches
where source_kind = 'oracle_exp' and source_owner = 'MORTORSOR_TEST_ONLY' and scope = 'undergraduate'
  and content_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex')
  and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb;

commit;
