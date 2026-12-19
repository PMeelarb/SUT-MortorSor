const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { createExport, parseOracleScope, previewImport } = require('./academic-mirror-data');
const fixture = require('../test/fixtures/academic-mirror');

async function main() {
    const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, 'oracle-read-only': { type: 'boolean' },
        scope: { type: 'string' }, out: { type: 'string' } } });
    if (Boolean(values['dry-run']) === Boolean(values['oracle-read-only'])
        || (values['dry-run'] && values.scope !== undefined) || (values['oracle-read-only'] && (!values.scope || !values.out))) {
        throw new Error('Use --dry-run [--out file.json] or --oracle-read-only --scope approved-scope.json --out file.json');
    }
    let file;
    let excludedTestPrograms;
    if (values['dry-run']) {
        file = createExport(fixture());
    } else {
        const approved = parseOracleScope(JSON.parse(readFileSync(values.scope, 'utf8')));
        const { ACADEMIC_ORACLE_USER: user, ACADEMIC_ORACLE_PASSWORD: password, ACADEMIC_ORACLE_CONNECT_STRING: connectString } = process.env;
        if (!user || !password || !connectString) throw new Error('Set the dedicated read-only Oracle connection environment');
        const oracle = require('oracledb');
        const { readOracleAcademic } = require('./oracle-academic-export');
        const connection = await oracle.getConnection({ user, password, connectString });
        try {
            const result = await readOracleAcademic(connection, oracle.OUT_FORMAT_OBJECT, approved);
            file = createExport(result.rows, result.selection);
            if (approved.allUndergraduate) excludedTestPrograms = result.excludedTestPrograms;
        } finally {
            await connection.close();
        }
    }
    const { report } = previewImport(file);
    if (!report.valid) {
        console.error(JSON.stringify({ valid: false, errors: report.errors, warnings: report.warnings }));
        process.exitCode = 1;
        return;
    }
    if (values.out !== undefined) writeFileSync(values.out, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ mode: file.source.mode, content_sha256: file.content_sha256,
        excluded_test_programs: excludedTestPrograms,
        source_rows: Object.fromEntries(Object.entries(file.tables).map(([table, rows]) => [table, rows.length])),
        wrote_local_file: values.out !== undefined }, null, 2));
}

main().catch(error => {
    console.error(error.code === 'EEXIST' ? 'Output already exists. Choose a new local file.'
        : error.code ? `Export failed (${/^(ORA|NJS|DPI)-\d+$/.test(error.code) ? error.code : 'filesystem or arguments'})`
            : error instanceof SyntaxError ? 'Invalid scope JSON' : error.message);
    process.exitCode = 1;
});
