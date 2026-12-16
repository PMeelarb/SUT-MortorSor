-- TEST DATA. Verify that all ten published views are scoped to the mock batch.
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
      and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb and status = 'published';

    if (select array_agg(id) from academic.published_snapshot) is distinct from array[mock_batch]
    or exists (
        select batch_id from academic.published_faculties where batch_id <> mock_batch
        union all select batch_id from academic.published_programs where batch_id <> mock_batch
        union all select batch_id from academic.published_courses where batch_id <> mock_batch
        union all select batch_id from academic.published_study_plans where batch_id <> mock_batch
        union all select batch_id from academic.published_offerings where batch_id <> mock_batch
        union all select batch_id from academic.published_meetings where batch_id <> mock_batch
        union all select batch_id from academic.published_curriculum_conditions where batch_id <> mock_batch
        union all select batch_id from academic.published_program_courses where batch_id <> mock_batch
        union all select batch_id from academic.published_exams where batch_id <> mock_batch
    ) then
        raise exception 'Published views contain rows outside the published mock snapshot';
    end if;

    select array[
        (select count(*) from academic.published_faculties), (select count(*) from academic.published_programs),
        (select count(*) from academic.published_courses), (select count(*) from academic.published_study_plans),
        (select count(*) from academic.published_offerings), (select count(*) from academic.published_meetings),
        (select count(*) from academic.published_curriculum_conditions),
        (select count(*) from academic.published_program_courses), (select count(*) from academic.published_exams)
    ] into counts;
    if counts <> array[1, 1, 2, 3, 2, 3, 0, 0, 0]::bigint[] then
        raise exception 'Unexpected counts in published views: %', counts;
    end if;
end;
$mock$;

select s.id as mock_batch_id, c.code, c.name_en as test_course, s.published_at
from academic.published_snapshot s join academic.published_courses c on c.batch_id = s.id
order by c.code;

commit;
