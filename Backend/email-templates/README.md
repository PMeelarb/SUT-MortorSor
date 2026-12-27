# เทมเพลตอีเมล Supabase Auth (ภาษาไทย)

Supabase เก็บเทมเพลตไว้ใน dashboard ไม่ได้อ่านจากไฟล์นี้ ไฟล์ในโฟลเดอร์นี้เป็นต้นฉบับสำหรับก๊อปไปวาง

วิธีใช้: Supabase → Authentication → Emails → แท็บ **Templates** → เลือกเทมเพลต → ใส่ Subject → วาง HTML ทั้งไฟล์ในช่อง Body (Source) → Save

| เทมเพลตใน Supabase | Subject | ไฟล์ |
|---|---|---|
| Confirm signup | `ยืนยันอีเมลของคุณ - SUT MortorSor` | `confirm-signup.html` |
| Reset password | `ตั้งรหัสผ่านใหม่ - SUT MortorSor` | `reset-password.html` |
| Change email address | `ยืนยันการเปลี่ยนอีเมล - SUT MortorSor` | `change-email.html` |

หมายเหตุ
- ตัวแปรที่ใช้: `{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .SiteURL }}` ห้ามแก้วงเล็บปีกกา
- เมลบอกว่าลิงก์ใช้ได้ 1 ชั่วโมง ตรงกับค่าเริ่มต้น Email OTP Expiration (3600 วินาที) ถ้าเปลี่ยนค่านั้น ให้แก้ข้อความในไฟล์ด้วย
- ภาพประกอบใช้อีโมจิและ HTML ล้วน ไม่มีรูปจากเว็บภายนอก Gmail จึงไม่บล็อก
