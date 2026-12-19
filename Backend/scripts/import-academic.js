const { readFileSync, writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { createExport, previewImport } = require('./academic-mirror-data');
const fixture = require('../test/fixtures/academic-mirror');
const { buildStageSql, buildVerifySql } = require('./academic-mirror-stage');

try {
    const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, input: { type: 'string' },
        'stage-sql': { type: 'string' }, 'verify-sql': { type: 'string' } } });
    if (!values['dry-run'] || ((values['stage-sql'] !== undefined || values['verify-sql'] !== undefined) && !values.input)) {
        throw new Error('Usage: node Backend/scripts/import-academic.js --dry-run [--input local-file.json [--stage-sql staged.sql] [--verify-sql verify.sql]]');
    }
    const file = values.input === undefined ? createExport(fixture()) : JSON.parse(readFileSync(values.input, 'utf8'));
    const preview = previewImport(file);
    const { report } = preview;
    if (values['stage-sql'] && report.valid) writeFileSync(values['stage-sql'], buildStageSql(preview), { flag: 'wx', mode: 0o600 });
    if (values['verify-sql'] && report.valid) writeFileSync(values['verify-sql'], buildVerifySql(preview), { flag: 'wx', mode: 0o600 });
    const { program_courses_missing_catalog: exceptions, ...summary } = report;
    console.log(JSON.stringify({ mode: 'local-import-preview', ...summary,
        ...(exceptions ? { program_course_exception_keys: exceptions.length } : {}) }, null, 2));
    if (!report.valid) process.exitCode = 1;
} catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON input'
        : error.code ? `Import preview failed (${error.code})` : error.message);
    process.exitCode = 1;
}
