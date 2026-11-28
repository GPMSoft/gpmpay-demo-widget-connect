# GPMPay Widget connect: chuyển sang mô hình point

GPMPay chuyển từ **bill theo từng STK** sang **ví point + gói (subscription)**:

1. Đối tác nạp point vào ví của tài khoản chủ đối tác: đăng nhập web GPMPay bằng tài khoản chủ đối tác, vào trang **Ví**.
2. Đối tác dùng point để mua gói cho từng STK qua Partner API.

Thay đổi này **không tương thích ngược**. Các API bill cũ trả `410 Gone`, nên đối tác cần cập nhật code trước khi bản mới lên production.

## Đối tác cần làm gì

**1. Cập nhật API token**
Token cần có scope `partner:billing`. Nếu token hiện tại chưa có, vào **API tokens** để tạo lại token với đủ 4 scope: `partner:connect`, `partner:accounts:read`, `partner:billing`, `partner:webhooks`.

**2. Bỏ luồng bill, chuyển sang mua gói**

| Trước đây | Bây giờ |
|---|---|
| `POST /partner/bank-accounts/:id/bills` | `POST /partner/subscriptions` `{ planId, bankAccountId }`: trừ point, gói chạy ngay. Nếu STK đang có gói còn hạn, gói mới bắt đầu khi gói đó hết hạn |
| `POST/DELETE /partner/batch-orders` | Bỏ hẳn, không cần gộp bill nữa |
| `.../simulate-payment` | Bỏ hẳn |
| `GET /partner/bills`, `GET /partner/batch-orders` | Vẫn dùng được, nhưng chỉ để xem lịch sử bill cũ |

**3. Hiển thị giá gói bằng point**
`GET /partner/banks` trả giá gói bằng point thay cho VND. Các trường của mỗi gói:

- `point`: giá gốc
- `salePoint`: giá đang bán (khác `null` khi có giảm giá)
- `name`, `planMonths`
- `transactionLimit`: số giao dịch mỗi tháng (`null` là không giới hạn)
- `overagePoint`: số point cho mỗi giao dịch vượt ngưỡng

Các trường cũ `price`, `salePrice`, `amount` không còn.

**4. Sau khi kết nối, đọc `subscription` thay cho `trial`**
Không còn dùng thử. Khi user kết nối STK, GPMPay tự gắn một trong hai:
- quà của ngân hàng, nếu user chưa nhận quà ở ngân hàng đó;
- gói đối tác đã mua trước cho user.

Nếu không có cả hai, STK vẫn kết nối được nhưng chưa có gói.

- `onSuccess` có thêm `subscription: { id, source, status, expiresAt }`, hoặc `null` khi STK chưa có gói. Khi `null`, đối tác cần mua gói cho STK đó.
- `trial` vẫn được trả để code cũ không lỗi, nhưng nên chuyển sang đọc `subscription`.
- `GET /partner/bank-accounts` trả `active` (STK có gói dùng được), `subscription` và `expiresAt`. Lọc `expiresBefore` vẫn dùng được để tìm STK sắp hết hạn.

**5. Đồng bộ lại giao dịch sau khi mua hoặc gia hạn gói**
Khi STK chưa có gói, hết hạn hoặc hết lượt, giao dịch vẫn được ghi nhận nhưng tạm ẩn khỏi API và webhook. Khi mua hoặc gia hạn gói, các giao dịch này hiện lại nhưng **không bắn lại webhook**. Đối tác cần gọi `GET /partner/transactions` để lấy bù.

**6. Theo dõi số dư point**
Gọi `GET /partner/balance` để xem số dư và lịch sử point. Nếu số dư không đủ, mua gói và tự gia hạn sẽ thất bại, nên cần nạp point trước.

## API mới (scope `partner:billing`)

| Endpoint | Dùng để |
|---|---|
| `GET /partner/balance` | Xem số dư và lịch sử point. Thêm `includeBankAccount=true` để mỗi dòng kèm STK |
| `POST /partner/subscriptions` `{ planId, bankAccountId }` | Mua gói cho STK đã kết nối |
| `POST /partner/subscriptions` `{ planId, email }` | Mua trước cho user chưa kết nối. Gói ở trạng thái `PENDING` và tự kích hoạt khi user kết nối STK cùng ngân hàng |
| `GET /partner/subscriptions` | Xem các gói đã mua, gói quà và gói FREE của user, kèm số lượt đã dùng trong tháng (`usage`) |
| `PATCH /partner/subscriptions/:id` | Bật/tắt `autoRenew` (tự gia hạn), `allowOverage` (cho vượt ngưỡng), `overagePointCap` (trần point vượt ngưỡng mỗi tháng). Với gói quà: `fallbackToFree` (chuyển sang gói FREE khi quà hết hạn) |

## Lưu ý

- Tự gia hạn và vượt ngưỡng đều trừ point của chủ đối tác. Vượt ngưỡng chỉ áp dụng khi gói còn hạn. Gói không giới hạn lượt và gói FREE không có vượt ngưỡng.
- Nếu tài khoản đối tác bị tắt: các gói đã mua vẫn chạy tới hết hạn, nhưng không tự gia hạn, không trừ vượt ngưỡng và không mua mới được.

Code mẫu đầy đủ, chạy được trên sandbox: xem repo demo Widget connect (`server.js`, `public/app.js`).
