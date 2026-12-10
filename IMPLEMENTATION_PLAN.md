# Kế hoạch triển khai — Cloudflare EPUB Library

## Mục tiêu

Ứng dụng web production để:

- Quản lý ebook EPUB: tải lên, xem danh sách, sửa metadata, tải xuống, xóa.
- Đọc EPUB trực tuyến bằng ePubViewer.
- Lưu tiến trình đọc web trong D1.
- Đồng bộ tiến trình tương thích KOReader/KOSync.
- Hỗ trợ PWA/offline và bảo vệ dữ liệu theo tài khoản.
- Triển khai frontend trên Cloudflare Pages và API trên Cloudflare Workers.

## Công nghệ dự kiến

- Frontend: React + TypeScript + Vite
- API: Hono + TypeScript trên Cloudflare Workers
- Database: Cloudflare D1
- File storage: Cloudflare R2
- Reader: pgaskin/ePubViewer
- Offline: PWA, IndexedDB/Cache Storage
- Xác thực: email/mật khẩu, mật khẩu băm bằng PBKDF2 (Web Crypto), cookie session HttpOnly/Secure/SameSite

## Cấu trúc dự án đề xuất

```text
ebooks/
├── apps/
│   ├── web/
│   │   ├── src/
│   │   └── public/
│   └── api/
│       ├── src/
│       └── migrations/
├── packages/
│   └── shared/
├── package.json
├── pnpm-workspace.yaml
├── wrangler.toml
└── IMPLEMENTATION_PLAN.md
```

## Mô hình dữ liệu D1

### users

- `id`, `email`, `password_hash`, `salt`, `password_iterations`, `created_at`, `updated_at`

### sessions

- `id`, `user_id`, `expires_at`, `created_at`, `revoked_at`

### books

- `id`, `user_id`, `title`, `authors`, `description`, `language`, `publisher`, `identifier`
- `r2_key`, `original_filename`, `content_type`, `file_size`, `cover_r2_key`
- `created_at`, `updated_at`, `deleted_at`

### reading_positions

- `id`, `user_id`, `book_id`, `source`, `cfI`, `chapter`, `percentage`, `progress`, `device`, `device_id`, `revision`, `updated_at`

### rate_limits

- `key`, `window_start`, `count`, `expires_at`

## API quản lý

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`
- `GET /api/v1/books`
- `POST /api/v1/books` (multipart upload)
- `GET /api/v1/books/:id`
- `PATCH /api/v1/books/:id`
- `GET /api/v1/books/:id/file`
- `DELETE /api/v1/books/:id`
- `GET /api/v1/books/:id/position`
- `PUT /api/v1/books/:id/position`

## Giao thức KOReader/KOSync

Cần triển khai compatibility routes qua Worker:

- `GET /healthcheck`
- `POST /users/create`
- `GET /users/auth`
- `DELETE /users/me`
- `PUT /users/password`
- `PUT /syncs/progress`
- `GET /syncs/progress/:document`

Header xác thực:

- `x-auth-user`
- `x-auth-key`

Xác thực KOReader dùng mật khẩu được client băm thành MD5; Worker KHÔNG sử dụng MD5 làm băm lưu trữ chính của tài khoản, mà chỉ ánh xạ credential sync riêng đã lưu an toàn. Cần xác nhận payload và response bằng conformance test trước khi phát hành.

## Luồng đọc online

1. Người dùng đăng nhập và mở sách.
2. Frontend gọi endpoint file xác thực quyền sở hữu.
3. EPUB được nạp từ response Blob/ArrayBuffer vào ePubViewer.
4. Viewer phát hiện vị trí CFI, phần trăm, chương.
5. Frontend debounce tiến trình và gọi API lưu D1.
6. Khi đóng tab hoặc chuyển trạng thái ẩn, frontend cố gắng gửi bản cập nhật cuối.

### Đồng bộ ngoại tuyến

- PWA cache shell ứng dụng và manifest.
- EPUB đã mở được lưu IndexedDB/Cache Storage theo dung lượng cho phép.
- Tiến trình offline được lưu với timestamp và revision.
- Khi mạng trở lại, Worker thực hiện reconciliation theo `updated_at` và `revision`.

## Bảo mật

- Cookie HttpOnly/Secure/SameSite=Lax; CSRF protection cho mutating API.
- Chống brute-force đăng nhập và giới hạn request theo IP/tài khoản.
- CORS whitelist Pages origin; không dùng wildcard với credential.
- EPUB bucket R2 tư nhân, không public bucket.
- Rate limit upload, authentication và sync.
- Giới hạn kích thước file và số lượng upload.
- Kiểm tra EPUB trước khi lưu: ZIP, mimetype và cấu trúc container/package.
- Escape metadata; không render HTML không tin cậy.
- Security headers: CSP, frame-ancestors, nosniff, referrer-policy.
- Không log cookie, header auth hoặc nội dung file.

## Chiến lược xung đột tiến trình

- Mỗi vị trí có `revision` tăng dần và `updated_at`.
- ePubViewer và KOReader cập nhật cùng một logical document qua `book_id`/`document_hash`.
- Dữ liệu mới nhất theo timestamp chiếm quyền ưu tiên.
- Khác thiết bị trong cùng mốc gần nhau cần hiển thị cảnh báo thay vì ghi đè im lặng.
- Bản cập nhật lạc hậu được từ chối nếu revision/ timestamp thấp hơn server.

## R2 và tính nhất quán

- Khóa file: `users/{userId}/books/{bookId}/book.epub`.
- Upload: multipart trong Worker hoặc pre-signed/upload URL cho production.
- D1 tạo record ở trạng thái `uploading`, sau đó R2 lưu file, cuối cùng cập nhật record `ready`.
- Xóa file trước hoặc sau bản ghi: có reconciliation job để dọn object/record orphaned.
- Không thực hiện transaction chéo D1/R2; dùng state và retry/idempotency key.

## PWA/offline

- App shell cache-first.
- EPUB cache theo dung lượng giới hạn.
- Không cache API xác thực hay response chứa dữ liệu tài khoản.
- Hiển thị trạng thái online/offline và đồng bộ hàng đợi.

## Kiểm thử

### Unit

- Hash session và credential
- Xác thực EPUB
- Xây dựng tên R2 key
- Reconciliation tiến trình
- Xử lý xung đột revision

### Integration

- Miniflare/Workers test với binding D1/R2
- Luồng đăng ký/đăng nhập/logout
- Upload/sửa/tải/xóa
- Mở ePubViewer và lưu tiến trình
- KOReader conformance suite nếu phù hợp

### E2E

- Tải EPUB và đọc trên browser
- Mất kết nối và đồng bộ lại
- Hai thiết bị cập nhật tiến trình
- Hai tài khoản không truy cập cross-account

## Phân giai đoạn

1. Tạo monorepo, cấu hình Pages/Worker/D1/R2 và migrations.
2. Hoàn thiện xác thực session và tài khoản.
3. Hoàn thiện API thư viện và upload R2.
4. Xây UI thư viện trên React.
5. Tích hợp ePubViewer và lưu tiến trình web.
6. Triển khai endpoint KOReader compatibility.
7. Thêm PWA/offline và reconciliation.
8. Viết test, CI, tài liệu vận hành và cấu hình production.

## Tiêu chí production-ready

- Không public R2 bucket.
- Tất cả endpoint tài liệu/chứa user đều kiểm tra ownership.
- Biến môi trường không chứa secret trong frontend.
- Migration D1 có thể rollback/thực thi idempotently.
- CI chạy lint, typecheck và test trước deploy.
- Upload và tiến trình offline được retry an toàn.
- Monitoring/logging không ghi dữ liệu nhạy cảm.
- Trang reader hoạt động trên Chromium/WebKit hiện đại.
- KOReader compatibility được xác nhận bằng conformance test hoặc thiết bị thực.

## Trạng thái implementation hiện tại

- [x] Monorepo và scaffold React/Worker.
- [x] Migration D1 initial.
- [x] PBKDF2 password hash và session cookie.
- [x] Register/login/logout/me local.
- [x] Upload/list/update/delete EPUB qua R2/D1.
- [x] Reader route với EPUB.js; đang chờ thay/đóng gói ePubViewer chính thức.
- [x] PWA manifest và app-shell service worker cơ bản.
- [ ] E2E browser với EPUB fixture thật.
- [ ] E2E reconciliation nâng cao và conformance suite thiết bị thực.
- [ ] Bổ sung cột/route password KOReader nếu đổi mật khẩu app.
- [ ] Production D1/R2 IDs và Cloudflare Pages/Worker deploy.
- [ ] CSP, CSRF, rate limit và security hardening.

## Trạng thái production hiện tại

- Đăng nhập production đã được xác nhận hoạt động trên browser.
- UI đã được thiết kế lại theo giao diện thư viện hiện đại.
- Tài khoản `ninhlh@live.com` đã có role `admin`.
- Admin panel cho phép xem tài khoản/số sách và thay đổi role.
- Pages `_worker.js` proxy `/api/*` sang Worker, cookie same-origin.

## Trạng thái production đã deploy

- Worker: https://ebook-api.ninhlh.workers.dev
- Pages: https://ebook-app-7mz.pages.dev
- D1: `912f8714-614b-4f86-b791-727389183774`
- R2: `ebook-files`
- Cloudflare account: `ninhlh@live.com`
- D1 migrations: đã áp dụng remote.
- Healthcheck: đã smoke test thành công.
- Register/session: đã smoke test thành công remote.
- KOSync auth/PUT/GET: đã smoke test thành công remote.
- Upload/list/download/delete: đã smoke test thành công remote.
- Tài khoản/data smoke test: đã dọn khỏi production D1.

## Hoàn thiện production gần nhất

- [x] EPub ZIP signature validator.
- [x] Auth/register/login and password-change hardening.
- [x] D1-backed auth and KOSync rate limits.
- [x] Password change revokes all sessions.
- [ ] Remove unused Zod/PWA plugin dependencies if not used.
- [ ] Run `npm audit` and patch PWA dependencies.
- [ ] Configure real D1/R2 IDs and deploy.
- [ ] Configure Cloudflare Pages environment `VITE_API_URL`.
- [ ] Configure custom domains and production CSP/CORS.
- [ ] Run KOReader conformance suite against HTTPS deployment.

Cloudflare setup commands:

```bash
npx wrangler d1 create ebook-db
npx wrangler r2 bucket create ebook-files
npx wrangler d1 migrations apply ebook-db --remote
npx wrangler deploy
```

Sau đó cập nhật `wrangler.toml` bằng database ID thật và deploy frontend Cloudflare Pages từ `apps/web/dist`.

## Các công việc bắt đầu ngay

1. Kiểm tra pnpm/Node hiện có.
2. Tạo scaffold frontend/Worker.
3. Thêm schema D1 và migration đầu tiên.
4. Thêm bindings D1/R2 trong cấu hình Wrangler.
5. Triển khai healthcheck và xác thực session cơ bản.
