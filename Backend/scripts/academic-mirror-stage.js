// Generate a reviewed artifact only. This module has no database client.
const insertionOrder = ['faculties', 'programs', 'courses', 'study_plans', 'curriculum_conditions',
    'program_courses', 'offerings', 'meetings', 'exams'];
const json = value => `convert_from(decode('${Buffer.from(JSON.stringify(value), 'utf8').toString('base64')}', 'base64'), 'UTF8')::jsonb`;

function buildStageSql({ batch, normalized, report }) {
    if (!report.valid) throw new Error('Cannot generate SQL for a failed validation');
    const fields = ['source_kind', 'source_owner', 'scope', 'content_sha256', 'extracted_at', 'source_metadata', 'audit_summary'];
    const inserts = insertionOrder.filter(name => normalized[name].length).map(name => `
    insert into academic.${name}
    select with_batch.* from jsonb_populate_recordset(null::academic.${name}, ${json(normalized[name])}) records
    cross join lateral jsonb_populate_record(records, jsonb_build_object('batch_id', staged_batch)) with_batch;`);
    return `-- Staged ${batch.source_metadata.mode} snapshot. Apply only to an explicitly approved target.\n` +
        `begin;\nset local search_path = pg_catalog;\ndo $stage$\ndeclare\n    staged_batch bigint;\nbegin\n` +
        `    insert into academic.import_batches (${fields.join(', ')}, status)\n` +
        `    select ${fields.join(', ')}, 'staged' from jsonb_populate_record(null::academic.import_batches, ${json(batch)})\n` +
        `    returning id into staged_batch;\n${inserts.join('\n')}\nend;\n$stage$;\ncommit;\n`;
}

function buildVerifySql({ batch, report }) {
    if (!report.valid) throw new Error('Cannot generate SQL for a failed validation');
    const identity = json({ source_kind: batch.source_kind, source_owner: batch.source_owner, scope: batch.scope,
        content_sha256: batch.content_sha256, mode: batch.source_metadata.mode });
    const findBatch = `from academic.import_batches b cross join lateral jsonb_to_record(${identity})
        expected(source_kind text, source_owner text, scope text, content_sha256 text, mode text)
        where b.source_kind = expected.source_kind and b.source_owner = expected.source_owner and b.scope = expected.scope
          and b.content_sha256 = expected.content_sha256 and b.source_metadata->>'mode' = expected.mode`;
    const checks = insertionOrder.map(name => `
    if (select count(*) from academic.${name} where batch_id = target.id) <> ${report.staged_rows[name]}
        or (select count(*) from academic.published_${name} where batch_id = target.id)
            <> (case when target.status = 'published' then ${report.staged_rows[name]} else 0 end) then
        raise exception 'Snapshot verification failed for ${name}';
    end if;`).join('\n');
    return `-- Read-only check for this validated snapshot.\nbegin isolation level repeatable read read only;\n` +
        `set local search_path = pg_catalog;\ndo $verify$\ndeclare\n    target academic.import_batches%rowtype;\nbegin\n` +
        `    select b.* into strict target ${findBatch};\n` +
        `    if target.status not in ('staged', 'published') or (select count(*) from academic.published_snapshot where id = target.id)
        <> (case when target.status = 'published' then 1 else 0 end) then
        raise exception 'Snapshot status or visibility check failed';
    end if;\n${checks}\n` +
        `    if (select coalesce(sum(source_row_count), 0) from academic.study_plans
        where batch_id = target.id and course_status = 'missing_course') <> ${report.warnings.PLAN_WITH_MISSING_COURSE ?? 0} then
        raise exception 'Missing course count differs from the import report';
    end if;
    if coalesce(target.audit_summary->'program_courses_missing_catalog', '[]'::jsonb)
        <> ${json(report.program_courses_missing_catalog ?? [])} then
        raise exception 'Program course exceptions differ from the import report';
    end if;
    if (select coalesce(jsonb_object_agg(term, total), '{}'::jsonb) from (
        select academic_year::text || '/' || semester::text as term, count(*) as total
        from academic.offerings where batch_id = target.id group by academic_year, semester
    ) terms) <> ${json(report.offering_terms)} then
        raise exception 'Offering counts by academic term differ from the import report';
    end if;
end;
$verify$;
select b.id as batch_id, b.status, b.content_sha256, true as snapshot_verified ${findBatch};
commit;\n`;
}

module.exports = { buildStageSql, buildVerifySql };
