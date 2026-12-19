// Chooses where academic data is read from. Default is Oracle, so behaviour is
// unchanged until ACADEMIC_SOURCE=supabase is set explicitly.
const fs = require('fs');
const { createAcademicRepository } = require('../repositories/academicRepository');
const { ORACLE_SOURCE, MIRROR_SOURCE } = require('../services/academicData');

const SOURCES = ['oracle', 'supabase'];

function academicSourceName(env = process.env) {
    const value = String(env.ACADEMIC_SOURCE ?? '').trim().toLowerCase() || 'oracle';
    if (!SOURCES.includes(value)) throw new Error('ACADEMIC_SOURCE must be "oracle" or "supabase"');
    return value;
}

// Metadata for responses that have no retrieved data (for example errors).
function academicSourceMetadata(env = process.env) {
    return academicSourceName(env) === 'supabase' ? MIRROR_SOURCE : ORACLE_SOURCE;
}

// Discrete fields instead of the raw URL: an sslmode in the URL would otherwise
// replace the verified TLS settings below.
function mirrorPoolConfig(env = process.env) {
    const raw = String(env.ACADEMIC_MIRROR_DATABASE_URL ?? '').trim();
    if (!raw) throw new Error('ACADEMIC_MIRROR_DATABASE_URL is required when ACADEMIC_SOURCE=supabase');
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new Error('ACADEMIC_MIRROR_DATABASE_URL is not a valid postgresql:// URL');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password) {
        throw new Error('ACADEMIC_MIRROR_DATABASE_URL must be postgresql://user:password@host:port/database');
    }
    const caFile = String(env.ACADEMIC_MIRROR_CA_FILE ?? '').trim();
    return {
        host: url.hostname, port: Number(url.port) || 5432,
        database: decodeURIComponent(url.pathname.replace(/^\//, '')) || 'postgres',
        user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
        ssl: { rejectUnauthorized: true, servername: url.hostname, ...(caFile ? { ca: fs.readFileSync(caFile, 'utf8') } : {}) },
        application_name: 'mortorsor-backend', max: 5,
        idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
    };
}

let mirrorPool = null;
function getMirrorPool(env = process.env) {
    if (!mirrorPool) {
        const { Pool } = require('pg');
        mirrorPool = new Pool(mirrorPoolConfig(env));
        // Idle client errors must not crash the server. Log the code only, never connection details.
        mirrorPool.on('error', error => console.warn('[academic-mirror] POOL_ERROR', error?.code || 'unknown'));
    }
    return mirrorPool;
}

function createRepository(database, env = process.env) {
    if (academicSourceName(env) === 'oracle') return createAcademicRepository(database);
    const { createMirrorRepository } = require('../repositories/mirrorRepository');
    return createMirrorRepository(getMirrorPool(env));
}

module.exports = { academicSourceName, academicSourceMetadata, mirrorPoolConfig, getMirrorPool, createRepository };
