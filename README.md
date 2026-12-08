# Khóa học C++ cùng Thầy Sinh

Web app học lập trình C++ cho học sinh: **31 bài học** trong 5 phần, Thầy Sinh
dẫn chuyện, trắc nghiệm qua bài đạt 2/3 số câu, **62 bài thực hành** chấm bằng g++ thật
(test mẫu + test ẩn, giới hạn 2 giây/test), giáo viên tạo tài khoản học sinh
theo lô.

- Học sinh phải **đăng nhập** mới học được.
- Giáo viên tạo tài khoản theo lô, cấp cho học sinh.
- Tiến trình lưu trên máy chủ (`data/store.json`); Firebase Firestore chỉ là
  bản sao dự phòng (client SDK, không bắt buộc — mất mạng vẫn học bình thường).

## Chạy local

Yêu cầu: **Node.js ≥ 18** và **g++** (để chấm bài thực hành).

```bash
npm install
npm start
```

Mở http://localhost:3000 (cổng mặc định 3000; đổi bằng biến môi trường `PORT`).

### Tài khoản giáo viên đầu tiên (seed)

Lần chạy đầu tiên, khi chưa có tài khoản nào, server tự tạo tài khoản giáo viên:

- Tên đăng nhập: `thaysinh`
- Mật khẩu: **mật khẩu ngẫu nhiên, chỉ in ra console của server trong lần
  chạy đầu tiên** (không lưu dạng text trong repo, chỉ lưu dạng hash
  scrypt trong `data/users.json`).

Đăng nhập bằng tài khoản đó, rồi vào mục **Giáo viên** để tạo tài khoản học
sinh theo lô (dán danh sách họ tên, tải file CSV tài khoản).

> `data/users.json` và `data/store.json` là file runtime, đã có trong
> `.gitignore`, không commit lên Git.

## Đẩy lên GitHub

```bash
cd khoa-hoc-cpp-thay-sinh
git init
git add .
git commit -m "Khoa hoc C++ cung Thay Sinh"
git remote add origin https://github.com/lopttgdtxtn-cloud/khoa-hoc-cpp-thay-sinh.git
git branch -M main
git push -u origin main
```

## Deploy lên Railway

1. Trên Railway: New Project → Deploy from GitHub repo → chọn repo
   `khoa-hoc-cpp-thay-sinh`.
2. Railway dùng **Dockerfile** của repo (đã có sẵn g++ trong image — bắt
   buộc vì server chấm bài bằng g++ thật).
3. Không cần biến môi trường nào khác ngoài `PORT` (Railway tự cấp).
   Cấu hình Firebase đã nhúng sẵn trong client, không cần secret nào khác.
4. `railway.json` đã cấu hình builder DOCKERFILE, start command
   `node server.js`, restart khi lỗi.

Lưu ý: tài khoản giáo viên seed được tạo lại từ đầu trên Railway (file
`data/users.json` không đi theo repo). Lần deploy đầu tiên, xem log của
Railway để lấy mật khẩu của tài khoản `thaysinh`, đăng nhập và đổi/cấp tài
khoản cho học sinh.

## Cấu trúc

```
server.js            Express server + API + judge (g++)
public/
  index.html         Single-page app
  app.js             Logic frontend (đăng nhập, bài học, trắc nghiệm, chấm bài)
  styles.css         Giao diện (đỏ đô / vàng Sigma)
  img/               Ảnh Thầy Sinh (nền trong suốt)
data/
  lessons.json       31 bài học (dẫn chuyện, lý thuyết, chạy tay, mã mẫu, quiz)
  practice.json      62 bài thực hành (test mẫu + test ẩn đã chạy bằng g++)
  users.json         Runtime — tài khoản (hash scrypt), không commit
  store.json         Runtime — tiến trình học, không commit
scripts/
  build_data.py      Script sinh data/*.json + kiểm chứng mã bằng g++
```

## API

| Method | Endpoint | Mô tả |
|---|---|---|
| GET | `/api/lessons` | Danh sách 31 bài (cần đăng nhập) |
| GET | `/api/lessons/:id` | Nội dung một bài |
| GET | `/api/practice?lessonId=` | Bài thực hành theo bài học |
| POST | `/api/auth/register` | Tạo tài khoản giáo viên đầu tiên / giáo viên tạo tài khoản lẻ |
| POST | `/api/auth/login` | Đăng nhập, trả token |
| POST | `/api/auth/bulk` | Giáo viên tạo tài khoản theo lô |
| GET/POST | `/api/progress` | Tiến trình học của người dùng |
| POST | `/api/judge` | Chấm code C++ (g++ -O2 -std=c++17, 2s/test) |

## Firebase

Project `khoa-hoc-cpp-thay-sinh` (Spark miễn phí, Firestore
`asia-southeast1`). Cấu hình web client đã nhúng trong `public/app.js`
(đây là cấu hình client công khai, không phải secret). Quy tắc Firestore
chỉ cho phép đọc/ghi khi đã đăng nhập (`request.auth != null`).
Tiến trình học được lưu chính trên server và **mirror** sang Firestore khi
kết nối được; nếu Firebase không truy cập được (offline), app vẫn chạy đầy
đủ bằng bộ nhớ trên server.
