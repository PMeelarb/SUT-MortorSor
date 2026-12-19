-- TEST DATA. Delete only rows introduced by 01_seed.sql, in dependency order.
begin;
set local search_path = pg_catalog;

do $mock$
declare
    mock_batch bigint;
begin
    select id into mock_batch from academic.import_batches
    where source_kind = 'oracle_exp' and source_owner = 'MORTORSOR_TEST_ONLY' and scope = 'undergraduate'
      and content_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex')
      and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb
    for update;
    if not found then
        return;
    end if;

    delete from academic.meetings m
    using (values ('940001', 'm1'), ('940001', 'm2'), ('940002', 'm3')) as seeded(class_id, meeting_key)
    where m.batch_id = mock_batch and m.oracle_class_id = seeded.class_id
      and m.source_row_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1:' || seeded.meeting_key, 'UTF8')), 'hex');
    delete from academic.offerings where batch_id = mock_batch and oracle_course_id = '930001'
      and academic_year = 2569 and semester = 1 and (oracle_class_id, section) in (('940001', '1'), ('940002', '2'));
    delete from academic.study_plans where batch_id = mock_batch and oracle_program_id = '920001'
      and year_level = 1 and semester = 1 and source_course_id in ('930001', '930002', '930099');
    delete from academic.courses where batch_id = mock_batch
      and (oracle_course_id, code) in (('930001', 'TEST-MIRROR101'), ('930002', 'TEST-MIRROR102'));
    delete from academic.programs where batch_id = mock_batch and oracle_program_id = '920001'
      and name = '[TEST DATA] Bachelor of Example Studies';
    delete from academic.faculties where batch_id = mock_batch and oracle_faculty_id = '910001'
      and name = '[TEST DATA] Faculty of Example Studies';

    -- No cascades. Unexpected dependent rows make the FK reject the delete and roll back all changes.
    delete from academic.import_batches where id = mock_batch;
end;
$mock$;

select not exists (
    select from academic.import_batches
    where source_kind = 'oracle_exp' and source_owner = 'MORTORSOR_TEST_ONLY' and scope = 'undergraduate'
      and content_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex')
      and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb
) as mock_batch_absent;

commit;
