-- TEST DATA. Run only in MortorSor-Academic-Test after Migration 001.
begin;
set local search_path = pg_catalog;

do $mock$
declare
    mock_batch bigint;
begin
    insert into academic.import_batches
        (source_kind, source_owner, scope, content_sha256, source_metadata, audit_summary, extracted_at, status)
    values ('oracle_exp', 'MORTORSOR_TEST_ONLY', 'undergraduate',
        encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex'),
        '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}',
        '{"test_data":true,"faculties":1,"programs":1,"courses":2,"study_plans":3,"offerings":2,"meetings":3}', now(), 'staged')
    returning id into mock_batch;

    insert into academic.faculties (batch_id, oracle_faculty_id, name)
    values (mock_batch, '910001', '[TEST DATA] Faculty of Example Studies');

    insert into academic.programs (batch_id, oracle_program_id, oracle_faculty_id, name, curriculum_year)
    values (mock_batch, '920001', '910001', '[TEST DATA] Bachelor of Example Studies', 2569);

    insert into academic.courses (batch_id, oracle_course_id, code, name_th, name_en, source_course_unit, credits)
    values (mock_batch, '930001', 'TEST-MIRROR101', '[TEST DATA] วิชาจำลองหนึ่ง', '[TEST DATA] Example Course One', '3', 3),
           (mock_batch, '930002', 'TEST-MIRROR102', '[TEST DATA] วิชาจำลองสอง', '[TEST DATA] Example Course Two', '2', 2);

    insert into academic.study_plans
        (batch_id, oracle_program_id, year_level, semester, source_course_id, oracle_course_id, course_status, source_row_count)
    values (mock_batch, '920001', 1, 1, '930001', '930001', 'resolved', 1),
           (mock_batch, '920001', 1, 1, '930002', '930002', 'resolved', 1),
           (mock_batch, '920001', 1, 1, '930099', null, 'missing_course', 1);

    insert into academic.offerings (batch_id, oracle_class_id, oracle_course_id, academic_year, semester, section, oracle_level_id)
    values (mock_batch, '940001', '930001', 2569, 1, '1', '1'),
           (mock_batch, '940002', '930001', 2569, 1, '2', '1');

    insert into academic.meetings
        (batch_id, oracle_class_id, source_row_sha256, iso_weekday, start_minute, end_minute, timing_status, source_row_count)
    select mock_batch, class_id,
        encode(sha256(convert_to('mortorsor-academic-mock-v1:' || meeting_key, 'UTF8')), 'hex'),
        weekday, starts, ends, 'verified', 1
    from (values ('940001', 'm1', 1, 540, 660), ('940001', 'm2', 3, 540, 600),
                 ('940002', 'm3', 2, 780, 900)) as mock_meeting(class_id, meeting_key, weekday, starts, ends);
end;
$mock$;

commit;
