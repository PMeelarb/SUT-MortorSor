# SUT MortorSor Plan

เว็บวางแผนการเรียนและจัดตารางเรียนสำหรับนักศึกษามหาวิทยาลัยเทคโนโลยีสุรนารี (มทส.) มี AI Academic Advisor ช่วยแนะนำรายวิชาตามหลักสูตรจริง มีระบบรีวิวรายวิชา และ Community ให้แชร์ตารางเรียนกับเพื่อน

<!-- 🔗 **Live demo:** https://<ใส่ลิงก์ Vercel ที่นี่> -->

## Screenshots

<!--
เพิ่มภาพหน้าจอ 2–3 รูปไว้ในโฟลเดอร์ docs/screenshots/ แล้วลบบรรทัด comment นี้ออก

| วางแผนการเรียน / ตารางเรียน | AI Academic Advisor | Community |
|---|---|---|
| ![Planner](docs/screenshots/planner.png) | ![AI Advisor](docs/screenshots/ai-advisor.png) | ![Community](docs/screenshots/community.png) |
-->

## Features

- **วางแผนการเรียนรายเทอม:** เลือกสาขา ชั้นปี ปีการศึกษา และภาคเรียน แล้วดูแผนการเรียนตามหลักสูตรจาก Oracle
- **จัดตารางเรียน:** ค้นหารายวิชา เลือกกลุ่มเรียน แสดงเป็นตารางรายสัปดาห์ และแจ้งเตือนเมื่อเวลาเรียนชนกัน
- **จัดตารางอัตโนมัติ:** แนะนำรายวิชาจากรายวิชาที่เปิดสอนจริงเท่านั้น และให้ผู้ใช้ยืนยันก่อนเพิ่มลงตาราง
- **AI Academic Advisor:** แชทถามเรื่องแผนการเรียน พิมพ์หรือพูดสั่งงานด้วยเสียงได้ Backend ค้นข้อมูลจากฐานข้อมูลก่อนส่งให้โมเดลเรียบเรียง (retrieval-based) และตรวจรหัสวิชากับข้อมูลจริงก่อนเพิ่มลงตาราง
- **รีวิวรายวิชา:** ให้คะแนนและเขียนรีวิวรายวิชา
- **Community:** เพิ่มเพื่อน ห้องแชท และแชร์ตารางเรียนลงแชท
- **บัญชีผู้ใช้และโปรไฟล์:** สมัคร/เข้าสู่ระบบด้วย Supabase Auth และบันทึกตารางเรียนแยกตามชั้นปีและเทอม

## Tech Stack

| ส่วน | เทคโนโลยี |
|---|---|
| Frontend | HTML, CSS, vanilla JavaScript (แยกโมดูลใน `Frontend/js/`), Supabase JS client |
| Backend | Node.js, Express |
| ข้อมูลหลักสูตร | Oracle Database (`oracledb`): หลักสูตร รายวิชา แผนการเรียน กลุ่มและเวลาเรียน |
| ข้อมูลผู้ใช้ | Supabase: Auth, โปรไฟล์, รีวิว, เพื่อน, ห้องแชท, ตารางเรียนที่บันทึกไว้ |
| AI | Groq API ผ่าน OpenAI-compatible SDK |
| Testing | Node.js built-in test runner (`node --test`) |

## Architecture

```mermaid
flowchart LR
    U[ผู้ใช้ / Browser] --> FE[Frontend<br/>HTML · CSS · JS]
    FE -->|REST API| BE[Backend<br/>Node.js + Express]
    FE -->|Auth · Community · Reviews| SB[(Supabase)]
    BE -->|หลักสูตร · ตารางเรียน| ORA[(Oracle Database)]
    BE -->|โปรไฟล์นักศึกษา| SB
    BE -->|สร้างคำตอบ AI| GQ[Groq API]
```

- Frontend เรียก Supabase โดยตรงสำหรับระบบสมาชิกและฟีเจอร์ชุมชน และเรียก Backend สำหรับข้อมูลหลักสูตรและ AI
- Backend แยกชั้น `routes` → `controllers` → `services` → `repositories` และเป็นที่เดียวที่ถือ credential ของ Oracle และ Groq

### API หลัก

| Method | Endpoint | หน้าที่ |
|---|---|---|
| GET | `/api/programs` | รายชื่อสาขา/หลักสูตร |
| GET | `/api/courses` | รายวิชาทั้งหมด |
| GET | `/api/recommend` | แผนการเรียนตามหลักสูตร |
| GET | `/api/terms` | ภาคเรียนที่มีการเปิดสอน |
| GET | `/api/timetable` | ตารางเรียนตามปีการศึกษาและภาคเรียน |
| GET | `/api/catalog/offerings` | รายวิชาที่เปิดสอนในเทอม |
| GET | `/api/course/:courseCode` | ข้อมูลรายวิชาสำหรับ AI |
| POST | `/api/aichat` | แชทกับ AI Academic Advisor |
| GET | `/api/ai/profile` | ข้อความต้อนรับตามโปรไฟล์นักศึกษา |
| POST | `/api/ai/courses/validate` | ตรวจรายวิชาที่ AI แนะนำกับข้อมูลจริง |

## Project Structure

```
Backend/
  server.js              จุดเริ่ม Express server
  src/routes/            กำหนด endpoint
  src/controllers/       รับ request / ส่ง response
  src/services/          logic ของ AI Advisor และข้อมูลหลักสูตร
  src/repositories/      query Oracle
  src/config/            การตั้งค่า Oracle และปีการศึกษา
  test/                  ชุดทดสอบ (node --test)
Frontend/
  auth.html              หน้าสมัคร / เข้าสู่ระบบ
  index.html             หน้าหลัก: วางแผนการเรียน ตารางเรียน AI และ Community
  js/                    โมดูลแยกตามฟีเจอร์ (timetable, ai-chat, community, review ...)
```

## เปิดใช้งานบนเครื่อง

1. รัน `npm ci` จากโฟลเดอร์หลักของโปรเจกต์
2. คัดลอก `Backend/.env.example` เป็น `Backend/.env` แล้วใส่ค่าการเชื่อมต่อ Oracle, Supabase และ Groq ของเครื่องที่ใช้งาน
3. คัดลอก `Frontend/supabase.local.example.js` เป็น `Frontend/supabase.local.js` แล้วกรอก Project URL และ Publishable Key ของโปรเจกต์ Supabase เดียวกับ Backend
4. รัน `node Backend/server.js` จากโฟลเดอร์หลักแล้วเปิด `Frontend/auth.html` ด้วย Live Server

ใช้ไฟล์ที่ลงท้ายด้วย `.example` เป็นตัวอย่างใน Git ไฟล์ตั้งค่าจริงอยู่ในเครื่อง สำหรับ Frontend ให้ใช้ Publishable Key เท่านั้น

## วาง Backend บน Render

[render.yaml](render.yaml) ตั้งค่าไว้ให้แล้ว: Node 24, โซนสิงคโปร์, แพ็กเกจฟรี และอ่านข้อมูลหลักสูตรจาก Supabase (ไม่ใช้ Oracle)

1. ใน Render เลือก **New → Blueprint** แล้วเลือก repository นี้
2. กรอกค่าที่ Render ถาม โดยใช้ค่าเดียวกับ `Backend/.env`: `ACADEMIC_MIRROR_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `GROQ_API_KEY`
3. `ALLOWED_ORIGINS` คือที่อยู่หน้าเว็บจริง เช่น `https://example.vercel.app` (ไม่มี `/` ท้าย)
4. เปิด `https://<ชื่อ service>.onrender.com/api/test` ต้องเห็นข้อความว่าพร้อมทำงาน

แพ็กเกจฟรีจะหลับเมื่อไม่มีคนใช้ 15 นาที ครั้งถัดไปใช้เวลาปลุกราว 1 นาที และตัวนับจำนวนครั้งของ AI จะเริ่มใหม่

## Testing

```bash
node --test Backend/test/*.test.js
```

ชุดทดสอบใช้ fixture แทนฐานข้อมูลและ AI จริง ครอบคลุม logic ของ AI Advisor, HTTP endpoints, AI Chat ฝั่ง Frontend และ session การเข้าสู่ระบบ
