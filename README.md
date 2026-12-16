# CRM System - Quản lý khách hàng & Telesales

Hệ thống CRM nhỏ gọn cho đội sale/telesales, xây dựng với React + Node.js + SQLite.

## Tính năng

- **Dashboard** — Thống kê cuộc gọi, khách hàng, follow-up, pipeline theo ngày/tháng
- **Khách hàng** — CRUD, tìm kiếm, lọc, import/export Excel
- **Cuộc gọi** — Nhập kết quả nhanh, lịch sử theo khách hàng
- **Follow-up** — Danh sách hôm nay, quá hạn, badge trên menu
- **Pipeline** — Kanban theo giai đoạn bán hàng
- **Báo cáo** — Theo sale/khu vực, export Excel
- **Phân quyền** — Admin / Manager / Sale / Telesale
- **Activity Timeline** — Lịch sử hoạt động theo từng khách hàng
- **Nhịp đặt đơn MT** — Đồng bộ lịch sử đơn khách MT từ Power BI (BI mảng sale), tính chu kỳ đặt, ngày dự kiến đặt tiếp, trạng thái (Đúng nhịp / Đến hạn / Trễ đơn / Ngưng đặt) cho từng điểm bán; tab "Nhịp đặt đơn" trong hồ sơ khách; sinh follow-up nhắc đơn

### Nhịp đặt đơn MT (Power BI)

Người phụ trách ngành hàng trong CRM được nối với **chuỗi** trong BI (cột `Kênh Bán Hàng`: WINMART, LOTTEMART, AEON, COOPMART…) qua trường *Hệ thống/chuỗi* (`chain_system`), tự khớp theo tên; có thể chọn tay trong tab "Nhịp đặt đơn" của khách. Điểm bán = `Mã đối tượng` trong BI, tự đồng bộ.

1. Đặt các biến `POWERBI_*` trong `backend/.env` (xem `.env.example`) — chỉ ở server, không đặt trên frontend.
2. Admin bấm **Đồng bộ từ BI** (trang *Nhịp đặt đơn*), hoặc đặt `BI_AUTO_SYNC=1` để tự đồng bộ mỗi ngày.
3. Manager/Admin bấm **Sinh follow-up nhắc đơn**: tạo 1 việc cho sale phụ trách mỗi khách có điểm "Đến hạn/Trễ đơn" (không tạo trùng nếu việc cũ chưa xử lý).

**Giao hàng (vận đơn):** cùng lần đồng bộ, CRM lấy bảng `van_chuyen` của BI (import từ Nhất Tín) và gắn vào điểm bán — chính xác theo PO (`Số Tham Chiếu` = `PONum`), dự phòng theo tên điểm nhận (khớp tên, rồi khớp gần đúng duy nhất trong chuỗi). Vận đơn không ghép được vẫn tính ở cấp chuỗi. Kết quả: Đúng hạn / NT giao trễ / Chọn DV chưa phù hợp (lỗi nội bộ) / Chưa có KQ. Thống kê 90 ngày tính lùi từ ngày gửi mới nhất trong dữ liệu vận đơn (không phải hôm nay, vì dữ liệu vận đơn trong BI cập nhật chậm hơn dữ liệu bán hàng).

**SKU:** mỗi điểm bán có số SKU đang bán (mua trong 90 ngày), SKU **chậm** (từng mua ≥2 ngày nhưng quá 90 ngày chưa mua lại), SKU **giảm** (SL 90 ngày giảm >50% so với 90 ngày trước), SKU **mới**, sức mua TB (SL/tháng/SKU), và "SKU còn thiếu" (≥40% điểm bán cùng chuỗi đang bán mà điểm này chưa mua trong 12 tháng). Xem ở cột "SKU" của bảng điểm bán (bấm để mở chi tiết) và bảng SKU theo chuỗi trong tab khách.

**KPI Sale (menu "KPI Sale"):** doanh thu MT gắn cho *sale chủ điểm bán* (sale có doanh thu lớn nhất ở điểm bán đó, ưu tiên 6 tháng gần nhất — vì cột Nhân viên KD trong dữ liệu bán hàng bị trống nhiều, nhất là từ T11), so với chỉ tiêu từ bảng BI `KPI_DS Theo NV` (chỉ tiêu BI mới có đến T6/2026 → các tháng sau tạm tham chiếu chỉ tiêu gần nhất, có dấu *). Tài khoản CRM tự khớp với sale BI theo họ tên; Admin chọn tay được (cột `users.bi_rep`). Sale/Telesale chỉ thấy phần của mình.

Lưu ý: số liệu theo *ngày chứng từ* (xuất hàng), chỉ lấy nhóm MT, chỉ giữ điểm bán có đơn trong 12 tháng gần nhất. Chu kỳ = trung vị khoảng cách giữa các ngày có đơn (cần ≥ 4 ngày có đơn).

## Yêu cầu

- Node.js >= 18
- npm >= 9

## Cài đặt & Chạy

### 1. Clone / Giải nén dự án

```bash
cd crm-app
```

### 2. Cài đặt & khởi động Backend

```bash
cd backend
npm install

# Copy file môi trường
copy .env.example .env

# Tạo database và seed data mẫu
npm run setup

# Chạy server (development)
npm run dev
```

Backend sẽ chạy tại: `http://localhost:5000`

### 3. Cài đặt & khởi động Frontend

```bash
cd ../frontend
npm install
npm run dev
```

Frontend sẽ chạy tại: `http://localhost:5173`

### 4. Truy cập ứng dụng

Mở trình duyệt: `http://localhost:5173`

## Tài khoản demo

| Vai trò   | Email                | Mật khẩu |
|-----------|----------------------|-----------|
| Admin     | admin@crm.com        | 123456    |
| Manager   | manager1@crm.com     | 123456    |
| Sale      | sale1@crm.com        | 123456    |
| Telesale  | sale3@crm.com        | 123456    |

## Cấu trúc thư mục

```
crm-app/
├── backend/
│   ├── migrations/       # Schema database
│   ├── seeds/            # Dữ liệu mẫu
│   ├── src/
│   │   ├── config/       # Database config
│   │   ├── middleware/   # Auth, roles
│   │   ├── routes/       # API endpoints
│   │   └── utils/        # Helpers
│   ├── .env.example
│   ├── package.json
│   └── server.js
├── frontend/
│   ├── src/
│   │   ├── api/          # Axios API calls
│   │   ├── components/   # Layout, Modal, Pagination...
│   │   ├── context/      # Auth context
│   │   ├── pages/        # Dashboard, Customers, CallLogs...
│   │   └── utils/        # Constants, helpers
│   ├── package.json
│   └── vite.config.js
└── README.md
```

## API Endpoints

| Method | Path | Mô tả |
|--------|------|-------|
| POST | /api/auth/login | Đăng nhập |
| GET | /api/auth/me | Thông tin user hiện tại |
| GET | /api/customers | Danh sách khách hàng |
| POST | /api/customers | Thêm khách hàng |
| GET | /api/customers/:id | Chi tiết + timeline |
| GET | /api/customers/export/excel | Export Excel |
| POST | /api/customers/import/excel | Import Excel |
| GET | /api/call-logs | Lịch sử cuộc gọi |
| POST | /api/call-logs | Nhập cuộc gọi mới |
| GET | /api/follow-ups | Danh sách follow-up |
| GET | /api/pipeline | Pipeline theo giai đoạn |
| GET | /api/dashboard | Số liệu dashboard |
| GET | /api/reports/calls | Báo cáo cuộc gọi |
| GET | /api/users | Danh sách users |
| GET | /api/areas | Danh sách khu vực |

## Phân quyền

| Tính năng | Admin | Manager | Sale | Telesale |
|-----------|-------|---------|------|----------|
| Xem tất cả KH | ✅ | Theo KV | Của mình | Của mình |
| Tạo/sửa KH | ✅ | ✅ | ✅ | ✅ |
| Xóa KH | ✅ | ✅ | ❌ | ❌ |
| Quản lý users | ✅ | ❌ | ❌ | ❌ |
| Xem báo cáo | ✅ | Theo KV | ❌ | ❌ |

## Công nghệ sử dụng

**Backend:** Node.js, Express, better-sqlite3, JWT, ExcelJS, Multer, bcryptjs

**Frontend:** React 18, Vite, Tailwind CSS, TanStack Query, React Router, Recharts, react-hot-toast

## Lưu ý

- File database SQLite được lưu tại `backend/crm.db`
- Import Excel tối đa 5MB
- Để chạy production, build frontend: `npm run build` rồi serve thư mục `dist/`
