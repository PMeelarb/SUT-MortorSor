-- TEST DATA. Run only after 02_verify_staged.sql passes in MortorSor-Academic-Test.
begin;
set local search_path = pg_catalog;

do $mock$
declare
    mock_batch bigint;
begin
    select id into strict mock_batch from academic.import_batches
    where source_kind = 'oracle_exp' and source_owner = 'MORTORSOR_TEST_ONLY' and scope = 'undergraduate'
      and content_sha256 = encode(sha256(convert_to('mortorsor-academic-mock-v1', 'UTF8')), 'hex')
      and source_metadata = '{"mode":"mock","fixture":"mortorsor-academic-mock-v1"}'::jsonb and status = 'staged'
    for update;

    if exists (select from academic.import_batches
        where source_kind = 'oracle_exp' and scope = 'undergraduate' and status = 'published') then
        raise exception 'A snapshot is already published. The mock publish will not replace it.';
    end if;

    -- The partial unique index also rejects a concurrent publish in the same scope.
    update academic.import_batches set status = 'published', published_at = now()
    where id = mock_batch;
end;
$mock$;

commit;
