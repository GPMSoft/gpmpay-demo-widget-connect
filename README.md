# GPMPay Widget connect — đối tác mẫu

Một "phần mềm bán hàng" giả lập, nhúng widget GPMPay để người dùng kết nối tài
khoản ngân hàng **ngay trên trang của đối tác**, không phải sang GPMPay. Dùng để:

- kiểm thử đầu-cuối widget trên sandbox,
- demo cho đối tác,
- làm code mẫu tích hợp: Express + HTML tĩnh, không framework, chép sang stack nào cũng được.

API token đối tác chỉ nằm ở server (`server.js`), không bao giờ xuống trình duyệt —
đối tác thật cũng phải làm như vậy.

## Đối tác đang tích hợp: cần thay đổi gì (mô hình point)

GPMPay chuyển từ **bill theo STK** sang **ví point + gói (subscription)**. Đối tác nạp
point vào tài khoản chủ đối tác trên web GPMPay (đăng nhập bằng tài khoản chủ đối
tác, vào trang Ví), rồi dùng point mua gói cho từng người dùng qua Partner API.
Đây là thay đổi phá vỡ tương thích, cần sửa trước khi bản mới lên production.

| Trước | Bây giờ |
|---|---|
| `POST /partner/bank-accounts/:id/bills` (tạo bill gia hạn) | **410 Gone**. Dùng `POST /partner/subscriptions` `{ planId, bankAccountId }`: trừ point của chủ đối tác, gói chạy ngay |
| `POST /partner/batch-orders`, `DELETE /partner/batch-orders/:id` (gộp bill) | **410 Gone**. Không cần gộp nữa: nạp point một lần trên web GPMPay |
| `POST /partner/bills/:id/simulate-payment`, `POST /partner/batch-orders/:id/simulate-payment` | **410 Gone** |
| `GET /partner/bills`, `GET /partner/batch-orders` (+ `/:id`) | Giữ, chỉ để đọc lịch sử bill cũ |
| Kết nối xong được cấp dùng thử (`trial`) | Không còn dùng thử. GPMPay tự gắn **quà** của ngân hàng (nếu user chưa nhận quà tại ngân hàng đó) hoặc gói đối tác **mua trước**. Không có nguồn nào thì STK **vẫn kết nối được**, chưa có gói |
| `onSuccess({ ..., trial })` | Thêm `subscription`: `{ id, source, status, expiresAt }` hoặc `null` (STK chưa có gói, cần mua). `trial` vẫn trả để code cũ không lỗi (`true` khi gói gắn lúc kết nối là quà), nên chuyển sang đọc `subscription` |
| Giá gói trong `GET /partner/banks` là VND (`price`, `salePrice`, `amount`) | Giá là point: `point`, `salePoint` (giá đang bán nếu khác null), kèm `name`, `planMonths`, `transactionLimit` (`null` = không giới hạn), `overagePoint` |

Endpoint mới (scope `partner:billing`):

| Endpoint | Dùng để |
|---|---|
| `GET /partner/balance` | Số dư point của chủ đối tác + toàn bộ lịch sử point của ví (cả nạp trên web, điều chỉnh của admin); dòng do Partner API gây ra có `partnerId`; thêm `includeBankAccount=true` để mỗi dòng kèm `bankAccount` (STK của gói) |
| `POST /partner/subscriptions` `{ planId, bankAccountId }` | Mua gói cho STK đã kết nối: gói `ACTIVE` ngay. STK đang có gói còn hạn thì gói mới bắt đầu khi gói đó hết hạn |
| `POST /partner/subscriptions` `{ planId, email }` | Mua trước cho user (chưa kết nối): gói `PENDING`, chưa tính hạn, tự kích hoạt khi user kết nối STK cùng ngân hàng |
| `GET /partner/subscriptions` | Gói đối tác đã mua, gói quà và gói FREE của user được quản lý (FREE chỉ xem), kèm lượt đã dùng trong tháng (`usage`) |
| `PATCH /partner/subscriptions/:id` | Sửa `autoRenew`, `allowOverage`, `overagePointCap` (gói đối tác mua), `fallbackToFree` (gói quà: chuyển sang FREE khi quà hết hạn) |

Lưu ý khi chuyển:

- **Đọc hiệu lực STK từ `subscription`**: `GET /partner/bank-accounts` trả `active`
  (STK đang có gói dùng được), `subscription` và `expiresAt` (lấy từ gói). Lọc
  `expiresBefore` vẫn dùng được để tìm STK sắp hết hạn.
- **STK chưa có gói / hết gói / hết lượt**: giao dịch vẫn được ghi nhận nhưng tạm
  không trả qua API và webhook. Mua hoặc gia hạn gói (hoặc bật vượt ngưỡng) thì
  các giao dịch này hiện lại, không mất, nhưng **không bắn lại webhook** — đối tác
  cần tự đồng bộ lại bằng `GET /partner/transactions`.
- **Tự động gia hạn và vượt ngưỡng** của gói đối tác mua đều trừ point của chủ đối
  tác. Vượt ngưỡng chỉ áp dụng trong thời hạn gói, gói hết hạn không trừ; gói
  không giới hạn lượt và gói FREE không có vượt ngưỡng. Người dùng được quản lý
  không tự sửa được các cài đặt này.
- **Số dư không đủ** thì mua gói / gia hạn thất bại: theo dõi `GET /partner/balance`
  và nạp trước trên web GPMPay.
- **Đối tác bị tắt**: gói đã mua chạy tới hết hạn, không tự gia hạn, không trừ vượt
  ngưỡng, không mua mới được.

## Luồng

```
Trình duyệt ── POST /api/connect ──> server.js ── POST /partner/connect-sessions ──> GPMPay
            <──────── linkToken ─────────────────────────────────────────────────────
GPMPayConnect.open({ token }) → iframe widget-connect.gpmpay.com → OTP → onSuccess
GPMPay ── POST /webhook (ký HMAC, header X-GPMPay-Signature) ──> server.js

Thanh toán: nạp point trên web GPMPay (tài khoản chủ đối tác) → POST /partner/subscriptions (mua gói bằng point)
```

## Chuẩn bị

1. Đăng nhập (sandbox: `sandbox-app.gpmpay.com` hoặc prod: `app.gpmpay.com`) bằng tài khoản sẽ làm chủ đối tác, tạo một **OAuth App** cho nền tảng (OAuth Apps → Tạo).
2. Gửi thông tin Oauth2 app + domain cho admin GPMPay để cấu hình.
3. Vào **API tokens** → Thêm, chọn **Nền tảng (Widget connect)** là app trên, tick
   đủ 4 scope `partner:connect`, `partner:accounts:read`, `partner:billing`,
   `partner:webhooks`. Sao chép token `gpm_...`.

## Chạy local

```bash
cp .env.example .env   # điền GPMPAY_PARTNER_TOKEN, WEBHOOK_SECRET
npm install
npm run dev            # http://localhost:4000
```

- Webhook tự tạo cần GPMPay gọi được vào `PUBLIC_URL/webhook`. GPMPay chặn địa
  chỉ nội bộ, nên khi chạy local hãy **bỏ tick "Tạo webhook tự động"**, hoặc mở
  tunnel (`cloudflared tunnel --url http://localhost:4000`) rồi đặt `PUBLIC_URL`
  là URL tunnel và khai URL đó vào `allowedOrigins`.
- OTP test: Liên hệ admin GPMPay
- Link **Video hướng dẫn / Mã nguồn / Tài liệu** ở đầu trang lấy từ `GUIDE_VIDEO_URL`,
  `SOURCE_CODE_URL`, `DOCS_URL` trong `.env` (để trống thì ẩn; chỉ nhận `http(s)://`).

## Trang demo có gì

Trang chia 6 tab (tab đang mở được nhớ trên URL, ví dụ `#billing`; mặc định mở **Demo nhanh**):

0. **Demo nhanh**: xem nhanh luồng liên kết như người dùng cuối thấy. Khung trình duyệt mô phỏng trang
   quản trị "Liên kết ngân hàng" của đối tác, thanh 3 bước (Website đối tác → Chọn ngân hàng & liên kết →
   Liên kết thành công). Bấm **+ Thêm mới** tạo phiên thật (kèm webhook tự động) và nhúng widget thật vào khung
   (`container`); xong hiện màn "Liên kết thành công" với STK tra từ `GET /partner/connect-sessions/:id`.
   Bảng trong khung là các STK đã kết nối; khối **Phía sau** ghi các API/callback đã chạy.
1. **Kết nối**
   - Nhập email/tên/SĐT → server tạo phiên (`POST /partner/connect-sessions`) → mở widget. Trong widget người dùng chọn
     ngân hàng và loại tài khoản (cá nhân / hộ kinh doanh / doanh nghiệp), nhập thông tin rồi xác thực OTP.
   - Kết nối không trừ point. GPMPay tự gắn quà hoặc gói đã mua trước; không có
     thì STK vẫn kết nối, chưa có gói cho tới khi đối tác mua gói ở tab Tài khoản ngân hàng.
   - **Nhật ký callback**: `onSuccess`, `onExit`, `onEvent` theo thời gian thực.
   - **Phiên kết nối**: server lưu `sessionId` trả về từ `POST /partner/connect-sessions`
     (đối tác thật lưu cùng mã khách/quán của mình). Nút **Tra cứu** gọi
     `GET /partner/connect-sessions/:id` để lấy kết quả chính thức (`PENDING` /
     `OPENED` / `COMPLETED` / `EXPIRED`, kèm STK và `subscription`) khi lỡ callback; demo tự tra sau
     mỗi `onSuccess` / `onExit`.
   - **Ngân hàng hỗ trợ** (`GET /partner/banks`): kèm mã `bin` để tự dựng VietQR và danh sách gói (giá bằng point).
2. **Tài khoản ngân hàng** (`GET /partner/bank-accounts`)
   - Cột **STK / VA nhận tiền**: STK chính và các VA (`vaAccounts`), số nào nhận được biến động thì có
     nhãn **Nhận tiền**. `vaRequired = true` (OCB, BIDV không có gói H2H…) nghĩa là ngân hàng chỉ báo
     biến động của VA: hiển thị và tạo VietQR bằng số VA, không dùng STK chính.
   - Cột **Gói**: nguồn (mua / quà / FREE) và trạng thái gói hiện tại của STK, từ trường `subscription`.
   - Lọc **"Hết hạn trước hoặc trong ngày"** (`expiresBefore`): STK sắp hết hạn tới ngày chọn, kể cả STK đã hết hạn, sắp theo hạn — để chủ động mua gói.
   - Mỗi STK: **mua gói** (hộp chọn gói của đúng ngân hàng STK, gửi `planId` +
     `bankAccountId` tới `POST /partner/subscriptions`), huỷ kết nối (mở widget ở chế độ huỷ).
   - Nút **Cài đặt gói** trên STK có gói (`subscription.id`), gửi `PATCH /partner/subscriptions/:id`.
     Cài đặt hiện tại lấy từ `GET /partner/subscriptions` (gói user tự mua không có trong đó, đối tác
     không sửa được). Gói đối tác mua: tự gia hạn, vượt ngưỡng. Gói quà (`subscription.source = GIFT`):
     chỉ có ô **Chuyển sang gói FREE khi quà hết hạn** (`fallbackToFree`).
     Quà tự nhận qua widget mặc định tắt; ngân hàng phải có gói FREE.
   - Khi bật `PAYMENT_SIMULATION`: nút **Giả lập giao dịch** cho từng STK (`POST
     /partner/simulator/transactions`) — chọn STK chính hoặc VA (bắt buộc VA khi
     `vaRequired = true`), chiều, số tiền, nội dung; giao dịch
     mang `source: SIMULATED` và bắn webhook như giao dịch thật.
3. **Giao dịch** (`GET /partner/transactions`): lọc nhiều STK cùng lúc
   (`bankAccountId=id1,id2`, tối đa 100), chiều tiền (`transferType=in|out`), nguồn
   (`source=REAL|SIMULATED`) và khoảng ngày (`startDate`, `endDate`).
4. **Ví & gói**
   - **Số dư** và **Lịch sử point** của chủ đối tác (`GET /partner/balance`).
   - **Gói đã mua** (`GET /partner/subscriptions`): STK, trạng thái, hạn, lượt đã
     dùng trong tháng; nút **Cài đặt** (`PATCH /partner/subscriptions/:id`) bật/tắt
     tự gia hạn, vượt ngưỡng và trần point vượt ngưỡng (chỉ hiện với gói có vượt ngưỡng).
   - **Mua trước theo email**: `POST /partner/subscriptions` với `email` + `planId`,
     gói `PENDING` tự kích hoạt khi user kết nối.
5. **Webhook**: payload `POST /webhook` của demo nhận được, kèm kết quả kiểm chữ
   ký.

## Nhúng widget vào trang của bạn

```html
<script src="https://sandbox-widget-connect.gpmpay.com/v1/connect.js"></script>
<script>
  GPMPayConnect.open({
    token: linkToken, // lấy từ server của bạn
    // subscription: { id, source, status, expiresAt } | null — null là STK chưa có gói, cần mua.
    onSuccess: ({ sessionId, bankAccountId, status, subscription, disconnected }) => {},
    onExit: ({ reason }) => {}, // user_closed | contact_admin | invalid_token | error
    onEvent: (name, data) => {},
  });
</script>
```

`connect.js` tải từ host nào thì mở widget ở host đó (prod: `https://widget-connect.gpmpay.com/v1/connect.js`).

Tuỳ chọn (không bắt buộc): `container` (nhúng thẳng vào trang thay cho popup,
iframe tự đổi chiều cao), `popup: { width, height }`, và
`appearance: { fontFamily, fontUrl, fontSize }` (`fontUrl` chỉ nhận Google
Fonts). Ở tab Kết nối của demo có khung "Hiển thị widget" để thử các tuỳ chọn này.
