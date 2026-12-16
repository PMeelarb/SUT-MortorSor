# Academic Mirror รอบตรวจ Phase 1–2

เป้าหมายคือให้ Backend อ่านข้อมูลวิชาการจาก snapshot ล่าสุดที่อนุมัติบน Supabase เมื่อขึ้น Production ส่วน Development ใช้ Oracle ตามเดิม ข้อมูล Supabase Auth โปรไฟล์ และชุมชนยังอยู่ในระบบเดิม รอบนี้จัดทำเฉพาะแบบ schema และสคริปต์ตรวจด้วยข้อมูลจำลอง

## Phase 1 ผลตรวจจากหลักฐานเดิม

| ประเด็น | หลักฐานที่มี | ต้องยืนยันก่อน Export จริง |
| --- | --- | --- |
| ตารางหลักและคีย์ | ภาพจาก Oracle SQL Developer แสดง schema `AVSREG` และคอลัมน์ ID หลัก 9 คู่เป็น `NUMBER` ผลตรวจ PK/Unique/FK ในขอบเขตสคริปต์เดิมคืน 0 แถว ส่วน aggregate ยืนยันว่า `FACULTYID`, `PROGRAMID`, `COURSEID` และ `CLASSID` ฝั่งตารางแม่ไม่มีค่าซ้ำหรือ `NULL` ในชุดที่ตรวจ | ยืนยัน owner, precision/scale, declared constraints และคีย์ของข้อมูลรอบใหม่ |
| ความสัมพันธ์หลัก | `EXP_PROGRAM → EXP_FACULTY`, `EXP_STUDYPLAN → EXP_PROGRAM`, `EXP_CLASS → EXP_COURSE` และ `EXP_CLASSTIMETABLE → EXP_CLASS` มี orphan 0 ในผลเดิม ส่วน `EXP_STUDYPLAN → EXP_COURSE` มี 61 แถวใน 16 `PROGRAMID` | รัน aggregate ซ้ำและตรวจจำนวนตามหลักสูตรในขอบเขตส่งออก |
| หลักสูตรและเทอม | โค้ดอ่าน `EXP_PROGRAM.PROGRAMYEAR` เป็นปีหลักสูตร, `EXP_CLASS.ACADYEAR` เป็นปีการศึกษา และ `EXP_STUDYPLAN.STUDENTYEAR` เป็นชั้นปี แยกเทอมของแผนออกจากเทอมที่เปิดจริง ข้อมูลเดิมรายงานปีการศึกษา 2563–2569 | ตรวจเทอมที่มีจริง เทอม 0 หรือค่าอื่น ปีที่ขาด และขอบเขตหลักสูตรปริญญาตรี โค้ดยืนยัน `EXP_CLASS.LEVELID = 1` สำหรับกลุ่มเรียน หลักฐานของวิธีจำแนก `EXP_PROGRAM` ยังไม่ครบ |
| วันและเวลา | ภาพ metadata ยืนยัน `EXP_SYSTIMESLOT.TIMESLOT` เป็น `NUMBER`, `TIMEOF` เป็น `CHAR`, `EXP_SYSTIMEWEEK.WEEKDAY` เป็น `NUMBER` และ `WEEKCALLLONG` เป็น `VARCHAR2` โค้ดเดิมบันทึกหลักฐานว่า `TIMESLOTTO` เป็น slot สุดท้ายที่เรียนอยู่ เมื่อ slot 144 คือ 11:55 และ 145 คือ 12:00 เวลาจบคือ 12:00 | ตรวจข้อมูลอ้างอิงทุกวัน ช่วง slot ที่ครอบคลุม เทอมที่ไม่มีกลุ่มหรือเวลา และข้อมูลสอบไม่ครบ |
| โครงสร้างหลักสูตรและข้อสอบ | โค้ดใช้ `EXP_PROGRAMSTRUCTURE` กับ `EXP_COURSEINPROGRAM` ผ่านคู่ `PROGRAMID, CONDITIONID` และใช้ `EXP_CLASSEXAM` สำหรับสอบกลางภาค/ปลายภาค (`M`/`F`) | ตรวจ composite key และความสัมพันธ์ครบชุดก่อนส่งออก `EXP_DEPARTMENT` ตรวจ metadata เท่านั้น จนกว่าจะยืนยันคีย์และความจำเป็น |
| จำนวนและพื้นที่ | หลักฐานเดิมมี 10 สำนักวิชา, 190 โปรแกรม, 4,584 รายวิชา, 6,941 แผน, 18,573 กลุ่ม และ 24,035 แถวเวลาเรียน รวม 54,333 แถวสำหรับหกตารางในขอบเขตเดิม | จำนวนจริงหลังกรองและขนาด PostgreSQL ยังไม่ทราบ คำสั่ง audit แสดง `NUM_ROWS × AVG_ROW_LEN` จากสถิติ Oracle เป็นค่าประมาณของแถวเต็ม และ Dry Run แสดงขนาด JSON ของชุดจำลอง PostgreSQL ต้องประเมินขนาดทั้งตารางและ index เมื่อมี snapshot ที่อนุมัติ |

หลักฐานที่ใช้มาจากภาพ SQL Developer ที่ผู้พัฒนาให้ไว้, `Backend/sql/ai-chat-metadata.sql`, `Backend/sql/ai-chat-join-evidence.sql`, โค้ด `academicSchema.js`, `academicRepository.js`, `courseController.js` และ `SUT_DATA_SOURCES.md` รอบนี้ไม่ได้เชื่อม Oracle หรือ Supabase จึงยังยืนยันจำนวนล่าสุด สิทธิ์อ่าน และสิทธิ์คัดลอกข้อมูลจริงไม่ได้

`oracle-academic-audit.sql` เป็นชุด `SELECT` สำหรับตรวจ metadata, คีย์, จำนวน, ความครอบคลุม และช่องว่างของเวลาเรียน เมื่ออนุมัติให้ตรวจจริง ให้ใช้ Oracle SQL Developer ด้วยบัญชี read-only และตรวจ metadata ก่อนรันส่วนที่อ้างตารางจริง `AVSREG` บัญชีที่อ่านได้อาจยังต้องขออนุญาตคัดลอกและจัดเก็บข้อมูลใน Supabase จากเจ้าของข้อมูล โดยให้อนุมัติระดับตาราง คอลัมน์ ขอบเขตปี และกลุ่มผู้เข้าถึงก่อน

## Phase 2 Schema ที่เสนอ

| ตารางใน `academic` | ข้อมูลและคีย์ |
| --- | --- |
| `import_batches` | Snapshot ข้อมูล Oracle มี owner, scope, เวลา extract/import, mapping คอลัมน์และ dictionary วัน/เวลาที่ใช้, ผลตรวจ และ SHA-256 ที่กันการนำ snapshot เดิมเข้าซ้ำ |
| `faculties`, `programs` | เก็บ `FACULTYID`, `PROGRAMID` และ `PROGRAMYEAR` ตามต้นทาง รองรับหลายรุ่นหลักสูตร |
| `courses` | ใช้ `COURSEID` เป็นคีย์ เก็บชื่อ รหัส หน่วยกิต และค่าหน่วยกิตต้นฉบับ รหัสวิชาซ้ำได้ระหว่างรุ่น |
| `study_plans` | คีย์ตามโปรแกรม ชั้นปี เทอม และ `COURSEID` ต้นทาง แถวที่ปลายทางขาดยังอยู่ในสถานะ `missing_course` พร้อม ID เดิมและจำนวนแถวที่รวม |
| `curriculum_conditions`, `program_courses` | เก็บโครงสร้างและสมาชิกกลุ่มวิชาผ่านคีย์ของโปรแกรมและเงื่อนไข |
| `offerings` | ใช้ `CLASSID` แยกกลุ่ม เก็บปีการศึกษา เทอม 1–3 และ section ตามต้นทาง |
| `meetings`, `exams` | รองรับหลายแถวต่อกลุ่ม เก็บ fingerprint ของชุดค่าในต้นทางเมื่อยังไม่มี row ID ที่ยืนยันแล้ว เวลาเรียนเก็บ raw slot/weekday คู่กับเวลาที่แปลงได้ ช่องที่ยืนยันไม่ได้เก็บ `NULL` และ `incomplete` |

ทุก foreign key ทางวิชาการมี `batch_id` เพื่อป้องกันการอ้างข้าม snapshot ปีหลักสูตรและปีการศึกษาใช้เลขปี พ.ศ. ตามสัญญาข้อมูลรอบนี้ หากพบข้อมูลคนละปฏิทินให้ตรวจต้นทางก่อนแปลง ชั้นปีและเทอมในแผนคงค่าตาม Oracle เมื่อพบวันและเวลาเดียวกันหลายแถว สคริปต์รักษาจำนวนแถวต้นทางผ่าน `source_row_count` หากต้องจำแนกวันเริ่มหรือสิ้นสุดของคาบหรือสถานที่ ให้ยืนยันคอลัมน์และคีย์ต้นทางก่อนขยาย mapping

ขั้นตอนในอนาคตคือโหลดเข้า `staged` แล้วเทียบจำนวนและชุดเทอมกับ snapshot เดิม อนุมัติก่อนสลับ `published` กับ `archived` ใน transaction เดียว Snapshot ที่เผยแพร่ต้องครอบคลุมชุดข้อมูลปัจจุบันและย้อนหลังตามขอบเขตที่อนุมัติ การจำลองตารางจะอ่านเทอมต้นทางจริงและแสดงกำกับเมื่อจับคู่กับเทอมเป้าหมาย โดยเก็บเทอมต้นทางไว้ใน `offerings` เสมอ

Migration สร้างเฉพาะ `academic` กับกลุ่มสิทธิ์ `academic_mirror_reader` แบบ `NOLOGIN` และให้สิทธิ์อ่านเฉพาะ `published_*` views ตัว views ใช้สิทธิ์ของเจ้าของ migration เพื่ออ่าน base tables ที่เปิด RLS และจำกัดผลตามสถานะ batch ผู้ใช้ Browser, Supabase `anon`, `authenticated` และ `service_role` ไม่ได้รับสิทธิ์บน schema นี้ รอบถัดไปต้องจัดบัญชี Backend แบบจำกัดสิทธิ์ มอบ membership ของกลุ่ม reader และใช้ PostgreSQL connection ฝั่งเซิร์ฟเวอร์โดยเก็บ credentials ใน hosting secrets ให้ `academic` อยู่นอก Exposed Schemas ของ Data API และใช้ผู้ดำเนินการนำเข้าคนละสิทธิ์กับ Runtime Backend. [Supabase PostgreSQL connection](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase custom schemas](https://supabase.com/docs/guides/api/using-custom-schemas)

## Dry Run ในเครื่อง

```powershell
node Backend/scripts/export-academic.js --dry-run
node Backend/scripts/import-academic.js --dry-run
node --test Backend/test/*.test.js
```

หากต้องการทดสอบการส่งต่อไฟล์ ให้ใช้ `--out <ไฟล์ใหม่ในเครื่อง>` กับ Export แล้วใช้ `--input <ไฟล์เดียวกัน>` กับ Import Dry Run สร้างไฟล์จาก fixture เท่านั้น และ Import แสดงผลสรุปโดยไม่โหลด `.env` หรือเชื่อมต่อฐานข้อมูล ความผิดปกติของคีย์และ dictionary ทำให้จบด้วยสถานะผิดพลาด ส่วนแถวขาดข้อมูลที่ยังเก็บได้แสดง warning สคริปต์รอบนี้ใช้ Node.js ที่ติดตั้งอยู่และไม่ต้องใช้ Environment Variables เพิ่ม

ไฟล์จำลองใช้ allowlist ตารางและคอลัมน์เท่านั้น Phase ถัดไปต้องใช้ `SELECT` ที่เลือกคอลัมน์จากไฟล์ mapping อย่างชัดเจน แปลง Oracle ID เป็นข้อความตั้งแต่จุด fetch เก็บวันที่สอบเป็น `YYYY-MM-DD` ตามวันปฏิทิน Gregorian และเวลาเป็น `HH24:MI` ตามเวลาท้องถิ่นของตารางสอบ ใช้ธุรกรรม read-only เพื่อให้ทุก query เห็น snapshot เดียวกัน ห้ามส่งออก `EXP_STUDENT`, รหัสนักศึกษา ชื่อหรือการติดต่อส่วนบุคคล ข้อมูลลงทะเบียน ผลการเรียน ข้อมูลผู้สอนรายบุคคล และ credentials เนื้อหาฟิลด์ข้อความต้องอยู่ในขอบเขตที่เจ้าของข้อมูลรับรอง. [Oracle read-only transactions](https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/SET-TRANSACTION.html)

รอบถัดไปต้องอนุมัติขอบเขตข้อมูลและบัญชีอ่าน Oracle ก่อน เริ่มจากรัน audit แล้วตรวจ migration และสิทธิ์บนฐานทดสอบที่ได้รับอนุญาต จากนั้นจึงพัฒนาเส้นทาง Import จริงและการสลับ snapshot การตั้งค่า Render, การเชื่อม Backend เข้ากับ Mirror และการใช้ Env ฝั่ง Production เป็น Phase ถัดไป

## ทดลอง Migration 001 บน MortorSor-Academic-Test

Migration ใช้ DDL มาตรฐานที่มีใน PostgreSQL 17 และใช้สิทธิ์ `CREATEROLE` กับ `CREATE` บนฐานเพื่อสร้าง Role และ schema เจ้าของ schema ใช้ `GRANT` และ `REVOKE` เฉพาะ object ใน `academic` ส่วน `CREATE ROLE` มีขอบเขตทั้ง PostgreSQL cluster การสร้าง `academic_mirror_reader` ไม่ต้องใช้ superuser และ Role นั้นอ่านได้เฉพาะ published views. [PostgreSQL 17 CREATE ROLE](https://www.postgresql.org/docs/17/sql-createrole.html) · [สิทธิ์ postgres บน Supabase Hosted](https://supabase.com/docs/guides/database/postgres/roles-superuser)

1. เปิด Supabase Dashboard ของโปรเจกต์ **MortorSor-Academic-Test** ตรวจชื่อโปรเจกต์ก่อนเปิด SQL Editor และตรวจใน **API Settings → Exposed schemas** ว่าไม่มี `academic`. [การตั้งค่า Exposed schemas](https://supabase.com/docs/guides/api/using-custom-schemas)
2. รันคำสั่งอ่านอย่างเดียวด้านล่าง ต้องได้ `database_name = postgres`, `connected_role = postgres`, เวอร์ชัน `17.12` ตามผลตรวจ, `can_create_role = true`, `can_create_schema = true`, ช่อง `academic_schema_exists` และ `reader_role_exists` เป็น `false` และ `api_roles_found = 3` ถ้าค่าไม่ตรงให้ตรวจโปรเจกต์หรือสิทธิ์ก่อนรัน Migration

```sql
select current_database() as database_name,
       current_user as connected_role,
       current_setting('server_version') as postgres_version,
       r.rolcreaterole or r.rolsuper as can_create_role,
       pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE') as can_create_schema,
       pg_catalog.to_regnamespace('academic') is not null as academic_schema_exists,
       exists (select from pg_catalog.pg_roles where rolname = 'academic_mirror_reader') as reader_role_exists,
       (select count(*) from pg_catalog.pg_roles
        where rolname in ('anon', 'authenticated', 'service_role')) as api_roles_found
from pg_catalog.pg_roles r
where r.rolname = current_user;
```

3. เปิด query ใหม่ใน SQL Editor วาง [ไฟล์ `001_academic_mirror.sql` ทั้งไฟล์](001_academic_mirror.sql) แล้วกด **Run** หนึ่งครั้ง ให้ `BEGIN` และ `COMMIT` อยู่ใน query เดียวกัน คำสั่งจะหยุดและ rollback ถ้าพบ schema/role ชื่อซ้ำ หรือพบว่า API Role ยังมีสิทธิ์ที่สืบทอดมา ถ้าเกิด error ให้บันทึก SQLSTATE และรัน Preflight ใหม่เพื่อตรวจว่าไม่มี schema หรือ role ค้าง
4. รันคำสั่งด้านล่างทีละ query ควรพบ `version = 001` หนึ่งแถว, `published_batches = 0` และผลตรวจสิทธิ์ทั้งสามช่องเป็น `false` สำหรับ `anon`, `authenticated` และ `service_role` ส่วน `academic_mirror_reader` ควรเห็น `can_use_schema = true`, `can_read_published = true` และ `can_read_batches = false` จากนั้นยืนยันอีกครั้งว่า `academic` ไม่อยู่ใน **Exposed schemas**

```sql
select version, applied_at, applied_by from academic.migration_history;
select count(*) as published_batches from academic.published_snapshot;
select r.rolname,
       pg_catalog.has_schema_privilege(r.oid, 'academic', 'USAGE') as can_use_schema,
       pg_catalog.has_table_privilege(r.oid, 'academic.published_snapshot', 'SELECT') as can_read_published,
       pg_catalog.has_table_privilege(r.oid, 'academic.import_batches', 'SELECT') as can_read_batches
from pg_catalog.pg_roles r
where r.rolname in ('anon', 'authenticated', 'service_role', 'academic_mirror_reader')
order by r.rolname;
```

### บันทึกเวอร์ชันเมื่อใช้ Supabase CLI ในอนาคต

- `academic.migration_history` บันทึกว่า DDL ของ Mirror สำเร็จ ส่วน Supabase CLI ใช้ `supabase_migrations.schema_migrations` ที่นับรุ่นจาก timestamp ของไฟล์ การรันผ่าน SQL Editor เพิ่มเฉพาะประวัติฝั่ง `academic`. [Supabase migration history](https://supabase.com/docs/guides/deployment/database-migrations)
- เมื่อเริ่มใช้ CLI ให้สร้างไฟล์รายเดียว `supabase/migrations/<timestamp>_academic_mirror.sql` ด้วย `supabase migration new academic_mirror` และนำเนื้อหา Migration 001 ไปใช้โดยตัดเฉพาะ `BEGIN;` และ `COMMIT;` ชั้นนอก ให้ CLI จัดการ transaction และบันทึกประวัติ เก็บ `DO` blocks ทั้งหมดและสร้าง `academic_mirror_reader` จาก migration นี้เพียงจุดเดียว ทดสอบไฟล์ที่จัดรูปแบบแล้วด้วย CLI รุ่นที่จะใช้ก่อน Deploy. [Supabase CLI workflows](https://supabase.com/docs/guides/local-development/cli-workflows) · [Supabase เรื่อง transaction ซ้อนใน migration](https://github.com/orgs/supabase/discussions/52761)
- สำหรับฐานที่รัน 001 ด้วย SQL Editor ไปแล้ว ให้ตรวจว่า schema, role, grants และ `academic.migration_history` ตรงกับไฟล์ฉบับ timestamp แล้วจึงใช้ `supabase migration repair --status applied <timestamp> --remote` กับโปรเจกต์ที่ยืนยันแล้ว คำสั่งนี้บันทึกประวัติเท่านั้น ฐานใหม่ที่ยังไม่มี `academic` ให้ใช้ขั้นตอน deploy ของ CLI ปกติ. [Supabase CLI migration repair](https://supabase.com/docs/reference/cli/supabase-migration-repair)

## Mock Data Import บน MortorSor-Academic-Test

เปิด SQL Editor ในโปรเจกต์ **MortorSor-Academic-Test** ที่รัน Migration `001` แล้ว ใช้ role `postgres` หรือเจ้าของ schema และตรวจชื่อโปรเจกต์บน Dashboard ก่อนกด Run เปิด query ใหม่และวาง SQL ทั้งไฟล์ทีละขั้นเพื่อให้คำสั่งใน transaction รันพร้อมกัน

| ลำดับ | ไฟล์ | ผลที่ควรเห็น |
| --- | --- | --- |
| 1 | [01_seed.sql](mock/01_seed.sql) | สร้าง batch `staged` มี Faculty 1, Program 1, Course 2, Study Plan 3, Offering 2 และ Meeting 3 ทุกชื่อและรหัสวิชาเป็นข้อมูลทดสอบ |
| 2 | [02_verify_staged.sql](mock/02_verify_staged.sql) | จำนวนและความสัมพันธ์ตรงตามชุดจำลอง มีแผน 1 แถวที่ตั้งใจให้เป็น `missing_course` และได้ `staged_rows_hidden = true` |
| 3 | [03_publish.sql](mock/03_publish.sql) | เมื่อผลขั้นที่ 2 ถูกต้อง ให้เปลี่ยนสถานะเฉพาะ Mock Batch เป็น `published` พร้อมเวลาที่เผยแพร่ ถ้ามี Snapshot ที่เผยแพร่แล้ว สคริปต์จะหยุดโดยคง Snapshot เดิม |
| 4 | [04_verify_published.sql](mock/04_verify_published.sql) | ตรวจครบ 10 Published Views ผลลัพธ์แสดง `TEST-MIRROR101` กับ `TEST-MIRROR102` จาก Mock Batch เดียว |
| 5 | [05_cleanup.sql](mock/05_cleanup.sql) | เมื่อเก็บผลตรวจแล้ว ลบเฉพาะแถวของชุดจำลองและได้ `mock_batch_absent = true` รันซ้ำได้ และถ้ามีแถวอื่นอ้างถึง batch เดียวกัน Cleanup จะ rollback |

Batch ระบุด้วย `source_owner = 'MORTORSOR_TEST_ONLY'`, metadata `mode = 'mock'`, ชื่อ fixture `mortorsor-academic-mock-v1` และ SHA-256 ของชื่อ fixture ค่า `source_kind = 'oracle_exp'` ใช้ตาม constraint ของ schema ข้อมูลทุกแถวเขียนขึ้นสำหรับการทดสอบ รอบนี้ไม่มีข้อมูลโครงสร้างหลักสูตร รายวิชาตามเงื่อนไข หรือข้อสอบ จึงคาดให้ Views สามรายการนี้คืน 0 แถว

ถ้าขั้นใดได้ error ให้หยุดก่อนเปิดขั้นถัดไป ตรวจข้อความ error และสถานะ batch จากผลที่มี โดยเฉพาะกรณี Seed ซ้ำหรือมี Snapshot อื่นเผยแพร่อยู่ Cleanup ใช้ได้ทั้งกับ batch ที่ยัง `staged` และ batch ที่ `published`

ทดสอบขั้นตอนทั้งหมดบน Local PostgreSQL ด้วย `node --test Backend/test/academic-mirror-postgres.test.js` ใช้ PostgreSQL binaries บน `PATH` หรือระบุ `ACADEMIC_MIRROR_TEST_PG_BIN` เป็นโฟลเดอร์ `bin` ของ PostgreSQL ในเครื่อง ตัวทดสอบสร้างฐานชั่วคราว และตรวจการปฏิเสธ Primary Key ซ้ำ, Foreign Key ที่ปลายทางไม่มี, การเผยแพร่ทับ snapshot อื่น และการ rollback เมื่อ Cleanup พบข้อมูลเพิ่มเติม

## Phase 3 เตรียม Snapshot จาก Oracle

1. ขออนุมัติรายการ `PROGRAMID` ระดับปริญญาตรี ช่วงปีการศึกษา และคอลัมน์จากเจ้าของข้อมูลก่อน ใช้ [`oracle-academic-audit.sql`](oracle-academic-audit.sql) ใน session read-only เพื่อตรวจคีย์และจำนวนจริง ทบทวนรายการอ้างอิงไม่พบ 61 แถวจากรายงานเดิม เทียบ `PLAN_WITH_MISSING_COURSE` กับผลนับ Oracle **ในขอบเขตโปรแกรมที่อนุมัติเดียวกัน** แถวที่ขาดยังมี `source_course_id` และ `source_row_count` ในสถานะ `missing_course` จำนวน 61 เป็นข้อมูลอ้างอิงรอบก่อน
2. ให้บัญชีเฉพาะงานที่มี `SELECT` บนตารางที่อนุมัติ ส่งค่า `ACADEMIC_ORACLE_USER`, `ACADEMIC_ORACLE_PASSWORD` และ `ACADEMIC_ORACLE_CONNECT_STRING` ให้ process ผ่านช่องทางจัดการ secrets ของเครื่อง เก็บไฟล์ในไดเรกทอรีส่วนตัวนอก repo สร้างไฟล์ scope JSON รูปแบบ `{"programIds":["100"],"fromYear":2563,"toYear":2569}` โดยใส่ ID และช่วงปีที่ได้รับอนุมัติ ค่าที่แสดงเป็นตัวอย่างเท่านั้น สคริปต์เปิด Oracle session แบบ `SET TRANSACTION READ ONLY`, ตรวจชนิดคอลัมน์จาก metadata และเลือกเฉพาะคอลัมน์ที่ระบุไว้. [Oracle read-only transactions](https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/SET-TRANSACTION.html)

   ```powershell
   node Backend/scripts/export-academic.js --oracle-read-only --scope "$env:TEMP/approved-scope.json" --out "$env:TEMP/academic-oracle.json"
   node Backend/scripts/import-academic.js --dry-run --input "$env:TEMP/academic-oracle.json" --stage-sql "$env:TEMP/academic-stage.sql" --verify-sql "$env:TEMP/academic-verify.sql"
   ```

   หากได้รับอนุมัติให้ส่งออกทุกหลักสูตรปริญญาตรี ใช้ scope รูปแบบ `{"allUndergraduate":true,"fromYear":2563,"toYear":2569}` โดยเปลี่ยนช่วงปีเป็นช่วงที่อนุมัติ ระบบใช้ `EXP_PROGRAM.LEVELID = 1` ใน transaction เดียวกับ Export และเว้นชื่อหลักสูตรที่มี `ทดสอบ` หรือคำ `test` สรุปจำนวนที่เว้นใน `excluded_test_programs` ส่วน manifest เก็บ `PROGRAMID` ที่เลือกจริงเพื่อให้ตรวจสอบย้อนกลับได้ ผลตรวจจาก Oracle SQL Developer พบ 190 `PROGRAMID` ระดับปริญญาตรีก่อนกรองชื่อทดสอบ

3. ตรวจผล `valid`, SHA-256, `staged_rows`, `offering_terms` และ warnings เทียบต้นทาง ตรวจชื่อและข้อความในไฟล์จริงว่าปลอดข้อมูลส่วนบุคคลก่อนส่งไปยังฐานทดสอบ การกรองอีเมลและรูปแบบ credentials เป็นเพียงตัวช่วย คอลัมน์ข้อความยังต้องตรวจด้วย ขอบเขต Export ครอบคลุมรายวิชาที่สัมพันธ์กับแผนหรือโครงสร้างของโปรแกรมที่เลือก กลุ่มเรียนใช้ `LEVELID = 1` และเทอม 1–3 ในช่วง `ACADYEAR` ที่อนุมัติ ปีหลักสูตรเก็บแยกตามต้นทาง และไม่มีการอนุมานว่าเทอมใดคือปัจจุบัน ถ้าต้องใช้วิชานอกหลักสูตรหรือข้อมูลปีอื่นต้องประเมินขอบเขตก่อนขยาย เทอมแผนนอก 1–3 และคีย์เสียที่ไม่ใช่รายวิชาหายจะทำให้ Validation ไม่ผ่าน
   หาก `EXP_COURSEINPROGRAM` อ้างถึงวิชาที่ไม่มีใน `EXP_COURSE` แต่รหัสวิชาและเงื่อนไขของหลักสูตรถูกต้อง ให้ตรวจ warning `PROGRAM_COURSE_WITH_MISSING_CATALOG` ไฟล์ staging เก็บรหัสและจำนวนซ้ำของรายการเหล่านี้ไว้ใน `audit_summary.program_courses_missing_catalog` แถวที่มีวิชาปลายทางครบเท่านั้นจะเข้า `academic.program_courses` เพื่อรักษา Foreign Key ส่วนรายการที่อ้างถึงเงื่อนไขที่ไม่มีหรือมีรหัสเสียยังทำให้ validation ไม่ผ่าน

4. เมื่อผลตรวจและสิทธิ์ผ่านแล้ว ให้ผู้ดูแลใช้การเชื่อมต่อ PostgreSQL ของ **MortorSor-Academic-Test** ที่ตั้ง TLS ตรวจใบรับรอง และใช้บัญชีที่เขียน staging ได้กับ Migration 001 รันไฟล์ SQL ที่ตรวจแล้วด้วย `psql -X -v ON_ERROR_STOP=1 --host <test-db-host> --port <port> --dbname postgres --username <test-import-role> --file <academic-stage.sql>` ให้ password ผ่านช่องทางของเครื่อง ไฟล์ SQL สร้างเพียง batch `staged` และลูกใน transaction เดียว การนำเข้า hash เดิมซ้ำจะถูกปฏิเสธโดย unique constraint
5. รัน `academic-verify.sql` ด้วยบัญชีที่อ่าน base tables และ published views ได้ คำสั่งอ่านอย่างเดียวระบุ batch ด้วย owner, hash และ mode ตรวจจำนวนรายตาราง จำนวนกลุ่มตามปีการศึกษา/เทอม `SUM(source_row_count)` ของแถว `missing_course` และการมองเห็นจาก Published Views ผลก่อนเผยแพร่ควรเป็น `staged` และ `snapshot_verified = true` หลังอนุมัติให้เผยแพร่ด้วยตนเอง โดยอัปเดต `status = 'published', published_at = now()` เฉพาะแถวที่ตรงทั้ง ID, hash, mode และสถานะ `staged` ภายใน transaction แล้วตรวจว่ากระทบหนึ่งแถว หากมี snapshot อื่นเผยแพร่อยู่ ให้หยุดและขออนุมัติแผนสลับ snapshot ก่อน สมมติฐานนี้ใช้กับฐานทดสอบว่าง ไม่ใช้ `03_publish.sql` ของ Mock กับข้อมูลจริง หลังเผยแพร่รัน `academic-verify.sql` อีกครั้งและต้องได้ `published` กับ `snapshot_verified = true`

ตรวจคำสั่งบน fixture ก่อนได้ด้วย `node Backend/scripts/export-academic.js --dry-run` และ `node Backend/scripts/import-academic.js --dry-run` สคริปต์ Import สร้างไฟล์ในเครื่องเท่านั้น การรันบน Oracle และ Supabase Test ต้องอนุมัติแยก และ Backend จะเริ่มอ่าน Mirror ใน Phase ถัดไป
