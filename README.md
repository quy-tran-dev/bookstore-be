# Bookstore Backend API

Hệ thống Backend cho ứng dụng Bookstore xây dựng trên nền tảng **NestJS**, **TypeScript**, **PostgreSQL**, và **Redis**.

---

## 🛠 Công nghệ sử dụng
- **Framework:** [NestJS](https://nestjs.com/) (TypeScript)
- **Database:** PostgreSQL
- **Caching & Session:** Redis
- **Authentication:** JWT, Google OAuth 2.0, WebAuthn (Passkey)
- **Payment Gateway:** VNPay Sandbox
- **Notification & Logging:** Discord Webhook, Nodemailer (Gmail SMTP)
- **Real-time:** Socket.IO

---

## 🚀 Hướng dẫn cài đặt và khởi chạy

### 1. Cài đặt các gói thư viện
```bash
npm install
# hoặc nếu dùng pnpm:
# pnpm install
```

### 2. Thiết lập biến môi trường (.env)
Sao chép file cấu hình mẫu `.env.example` thành `.env`:
```bash
# Trên Linux/macOS:
cp .env.example .env

# Trên Windows (Command Prompt / PowerShell):
copy .env.example .env
```
> **Lưu ý:** Mở file `.env` và cập nhật các thông số kết nối Database (PostgreSQL), Redis, Mail và các khóa bí mật phù hợp với môi trường của bạn.

### 3. Khởi chạy ứng dụng

```bash
# Chạy ở chế độ Development (Watch mode)
npm run start:dev

# Chạy ở chế độ Production
npm run build
npm run start:prod
```

Hệ thống Backend mặc định sẽ khởi chạy tại:
`http://localhost:1234`
