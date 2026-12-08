# -*- coding: utf-8 -*-
"""Build data/lessons.json and data/practice.json for the C++ course.
Reuses Ren'Py narration + quiz content from ~/workspace/renpy-cpp-so-hoc/
where it maps, and verifies EVERY lesson code sample and EVERY practice
reference solution by compiling and running with g++ (outputs are captured,
never hand-written).
Run: python3 scripts/build_data.py
"""
import json, os, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REN = os.path.expanduser("~/workspace/renpy-cpp-so-hoc")
with open(os.path.join(REN, "lessons_data.json"), encoding="utf-8") as f:
    REN_LESSONS = json.load(f)
with open(os.path.join(REN, "quiz_data.json"), encoding="utf-8") as f:
    REN_QUIZ = json.load(f)

# Ren'Py topic -> our lesson id
NARR_MAP = {"bai1": 13, "bai2": 8, "bai3": 9, "bai4": 10, "bai5": 12,
            "bai6": 24, "bai7": 31}
QUIZ_MAP = {"1": 13, "2": 8, "3": 9, "4": 10, "5": 12, "6": 24, "7": 31}

def ren_narration(bai_key, n=8):
    """First n dialogue lines of a Ren'Py topic, minus the quiz announcement."""
    lines = []
    for item in REN_LESSONS.get(bai_key, []):
        d = item.get("d", "").strip()
        if not d or "trắc nghiệm" in d:
            continue
        lines.append(d)
        if len(lines) >= n:
            break
    return lines

def ren_quiz(quiz_key, n=6):
    out = []
    for item in REN_QUIZ.get(quiz_key, [])[:n]:
        q = item["q"]
        if item.get("code"):
            q = q + "\n\nĐoạn mã:\n" + item["code"]
        out.append({"q": q, "options": item["opts"],
                    "answer": item["correct"], "explain": item["why"]})
    return out

def run_cpp(code, stdin_text, timeout=5):
    """Compile + run C++ code, return (ok, stdout, stderr)."""
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "a.cpp")
        exe = os.path.join(td, "a.out")
        with open(src, "w", encoding="utf-8") as f:
            f.write(code)
        c = subprocess.run(["g++", "-O2", "-std=c++17", src, "-o", exe],
                           capture_output=True, text=True, timeout=30)
        if c.returncode != 0:
            return False, "", c.stderr
        try:
            r = subprocess.run([exe], input=stdin_text, capture_output=True,
                               text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return False, "", "TIMEOUT"
        return r.returncode == 0, r.stdout.strip(), r.stderr

def L(id_, part, title, narration, theory, example, handTrace, code,
      codeInput, mistakes, quiz, tip):
    return {"id": id_, "part": part, "title": title, "narration": narration,
            "theory": theory, "example": example, "handTrace": handTrace,
            "code": code, "codeInput": codeInput, "codeOutput": "",
            "mistakes": mistakes, "quiz": quiz, "tip": tip}

LESSONS = []
# ---------------------------------------------------------------- Part I
LESSONS.append(L(1, "I", "Cấu trúc cơ bản (kiểu dữ liệu, biến, hằng, toán tử, ép kiểu)",
    ["Chào bạn! Mình là thầy Sinh. Hôm nay chúng ta bắt đầu học C++ từ những viên gạch đầu tiên.",
     "Hãy tưởng tượng biến là một chiếc hộp có dán nhãn: trong hộp đựng một giá trị, nhãn ghi kiểu của nó.",
     "Số nguyên thì dùng int, số thực dùng double, một ký tự dùng char, đúng/sai dùng bool.",
     "Máy tính không đoán ý bạn đâu: hộp int mà đựng 3.9 thì nó cắt còn 3, mất phần thập phân luôn.",
     "Hằng số const là hộp đã khóa: ghi một lần, dùng mãi, không ai sửa được. Rất hợp để lưu số PI hay giới hạn bài toán."],
    "Kiểu dữ liệu quyết định giá trị biến có thể chứa và phép toán được phép. int ~ ±2·10^9, long long ~ ±9·10^18, double số thực 15 chữ số. Toán tử: + - * / % (chia lấy dư chỉ dùng cho số nguyên), so sánh == != < >, logic && || !. Ép kiểu: (double)a / b để chia thực; nếu quên, 7/2 chỉ ra 3.",
    "Bài toán: cho hai số a, b. Tính tổng, hiệu, tích và thương (số thực) của chúng.",
    ["a = 7, b = 3", "Tổng: 7 + 3 = 10", "Hiệu: 7 - 3 = 4", "Tích: 7 * 3 = 21",
     "Thương nguyên: 7 / 3 = 2 (mất phần dư)", "Thương thực: (double)7 / 3 = 2.33333", "Số dư: 7 % 3 = 1"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long a, b;\n    if (!(cin >> a >> b)) return 0;\n    cout << a + b << '\\n';\n    cout << a - b << '\\n';\n    cout << a * b << '\\n';\n    cout << fixed << setprecision(5) << (double)a / b << '\\n';\n    cout << a % b << '\\n';\n    return 0;\n}\n",
    "7 3",
    ["Quên ép kiểu khi chia: 7/2 ra 3 chứ không phải 3.5.",
     "Dùng int cho số tới 10^9 rồi nhân hai số int gây tràn: hãy dùng long long.",
     "Nhầm = (gán) với == (so sánh) trong điều kiện if."],
    [{"q": "Kiểu nào lưu được số nguyên tới 10^12?", "options": ["int", "long long", "char", "bool"], "answer": 1, "explain": "int chỉ tới khoảng 2·10^9, long long tới khoảng 9·10^18 nên mới chứa được 10^12."},
     {"q": "7 / 2 trong C++ (cả hai đều int) cho kết quả gì?", "options": ["3.5", "3", "4", "2.5"], "answer": 1, "explain": "Chia hai số nguyên cho ra số nguyên, phần thập phân bị cắt bỏ."},
     {"q": "7 % 3 bằng bao nhiêu?", "options": ["2", "1", "0", "3"], "answer": 1, "explain": "7 chia 3 được 2 dư 1, nên 7 % 3 = 1."},
     {"q": "Từ khóa nào khai báo hằng số không được thay đổi?", "options": ["var", "const", "static", "final"], "answer": 1, "explain": "const khóa giá trị sau khi khởi tạo, dùng cho PI, giới hạn bài toán."}],
    "Nhớ: int tới 2·10^9, long long tới 9·10^18. Nghi ngờ tràn số thì dùng long long."))

LESSONS.append(L(2, "I", "Nhập xuất chuẩn (cin/cout, tối ưu ios::sync_with_stdio(false), freopen)",
    ["Bài này thầy dạy cách nói chuyện với máy tính: nhập dữ liệu vào, in kết quả ra.",
     "cin đọc từ bàn phím, cout in ra màn hình. Dấu >> là hút dữ liệu vào, << là đẩy dữ liệu ra.",
     "Nghe có vẻ chậm? Với bài thi có hàng triệu số, hai dòng tối ưu ios::sync_with_stdio(false); cin.tie(nullptr); sẽ cứu bạn khỏi TLE.",
     "Khi làm bài ở nhà, bạn có thể dùng freopen để đọc từ file input.txt và ghi ra output.txt, khỏi gõ tay mỗi lần test.",
     "Nhớ: nhập bao nhiêu số cũng được, miễn là đúng thứ tự đề bài cho."],
    "cin >> x đọc một giá trị (bỏ qua khoảng trắng, xuống dòng). Đọc chuỗi có khoảng trắng thì dùng getline sau khi cin.ignore(). Tối ưu tốc độ: ios::sync_with_stdio(false); cin.tie(nullptr); đặt đầu main. In số thực: fixed << setprecision(k). freopen(\"input.txt\",\"r\",stdin) chuyển hướng nhập từ file.",
    "Bài toán: nhập n rồi nhập n số nguyên, in ra tổng của chúng.",
    ["n = 5, các số: 1 2 3 4 5", "sum = 0", "Đọc 1 -> sum = 1", "Đọc 2 -> sum = 3", "Đọc 3 -> sum = 6", "Đọc 4 -> sum = 10", "Đọc 5 -> sum = 15", "In ra 15"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    long long sum = 0, x;\n    for (int i = 0; i < n; i++) { cin >> x; sum += x; }\n    cout << sum << '\\n';\n    return 0;\n}\n",
    "5\n1 2 3 4 5",
    ["Quên hai dòng tối ưu tốc độ khi n tới 10^6 số.",
     "Dùng getline ngay sau cin >> n mà không cin.ignore() nên đọc phải dòng trống.",
     "Tổng có thể tràn int: dùng long long cho tổng."],
    [{"q": "Dòng nào giúp cin/cout chạy nhanh hơn?", "options": ["ios::sync_with_stdio(false);", "using namespace std;", "#include <iostream>", "return 0;"], "answer": 0, "explain": "ios::sync_with_stdio(false) ngắt đồng bộ với C stdio, giúp nhập xuất nhanh hơn nhiều."},
     {"q": "Muốn đọc cả dòng có khoảng trắng thì dùng gì?", "options": ["cin >> s", "getline(cin, s)", "scanf", "cin.get()"], "answer": 1, "explain": "cin >> s dừng ở khoảng trắng, getline đọc trọn cả dòng."},
     {"q": "freopen(\"input.txt\", \"r\", stdin) dùng để làm gì?", "options": ["Ghi ra file", "Đọc dữ liệu từ file thay vì bàn phím", "Xóa file", "Đóng chương trình"], "answer": 1, "explain": "freopen chuyển hướng stdin sang file, tiện khi test nhiều lần."},
     {"q": "In số thực với 2 chữ số thập phân dùng gì?", "options": ["fixed << setprecision(2)", "cout << x", "printf(\"%d\")", "setprecision(2) một mình"], "answer": 0, "explain": "fixed << setprecision(2) in đúng 2 chữ số sau dấu chấm."}],
    "Đầu main luôn viết hai dòng tối ưu tốc độ, thành thói quen như thắt dây giày."))

LESSONS.append(L(3, "I", "Rẽ nhánh (if-else, switch, toán tử 3 ngôi)",
    ["Đời có ngã ba, code cũng có ngã ba: rẽ nhánh là lúc chương trình tự quyết định đi đường nào.",
     "Ví dụ điểm 85 thì loại Giỏi, 65 thì loại Khá: máy tính so sánh rồi chọn đúng một nhánh.",
     "if-else dùng khi điều kiện là một mệnh đề đúng/sai. switch gọn hơn khi so sánh một biến với nhiều giá trị cụ thể.",
     "Toán tử 3 ngôi a ? b : c là if-else viết gọn trên một dòng, hợp cho những lựa chọn ngắn.",
     "Cẩn thận: các nhánh phải bao hết mọi trường hợp, không để lọt trường hợp nào không có đường đi."],
    "if (điều kiện) { ... } else if (...) { ... } else { ... }. Điều kiện dùng ==, !=, <, >, <=, >=, kết hợp && (và), || (hoặc), ! (phủ định). switch (biến) { case giá_trị: ...; break; default: ...; } — quên break sẽ rơi xuyên xuống case dưới. Toán tử 3 ngôi: điều_kiện ? giá_trị_đúng : giá_trị_sai.",
    "Bài toán: nhập điểm số, xếp loại Giỏi (>=8), Khá (>=6.5), Trung bình (>=5), còn lại Yếu.",
    ["score = 8.5", "8.5 >= 8 ? Đúng -> in \"Gioi\"", "Nếu score = 7: 7 >= 8 sai, 7 >= 6.5 đúng -> \"Kha\"", "Nếu score = 4: mọi điều kiện sai -> nhánh else -> \"Yeu\""],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    double s;\n    if (!(cin >> s)) return 0;\n    if (s >= 8) cout << \"Gioi\\n\";\n    else if (s >= 6.5) cout << \"Kha\\n\";\n    else if (s >= 5) cout << \"Trung binh\\n\";\n    else cout << \"Yeu\\n\";\n    return 0;\n}\n",
    "8.5",
    ["Quên break trong switch làm chương trình chạy xuyên qua các case dưới.",
     "Viết if (a = 5) thay vì if (a == 5): gán luôn đúng, nhánh sai không bao giờ chạy.",
     "So sánh số thực bằng == dễ sai do sai số: nên so sánh với sai số epsilon."],
    [{"q": "Thiếu break trong một case của switch thì sao?", "options": ["Chương trình báo lỗi biên dịch", "Chạy xuyên xuống các case phía dưới", "Dừng chương trình", "Bỏ qua switch"], "answer": 1, "explain": "Không có break, chương trình rơi xuyên (fall-through) sang case tiếp theo."},
     {"q": "a > b ? a : b có nghĩa là gì?", "options": ["Nếu a > b thì lấy a, ngược lại lấy b", "Luôn lấy a", "So sánh rồi in ra true/false", "Gán b cho a"], "answer": 0, "explain": "Toán tử 3 ngôi: điều kiện đúng lấy giá trị trước dấu :, sai lấy giá trị sau."},
     {"q": "Muốn kiểm tra x nằm trong [0, 10] thì viết điều kiện nào?", "options": ["0 <= x <= 10", "x >= 0 && x <= 10", "x >= 0 || x <= 10", "x == 0 || x == 10"], "answer": 1, "explain": "C++ không có so sánh dây chuyền; phải dùng && để gộp hai điều kiện."},
     {"q": "Nhánh else trong if-else chạy khi nào?", "options": ["Luôn chạy", "Khi mọi điều kiện if/else-if đều sai", "Khi điều kiện đầu đúng", "Không bao giờ chạy"], "answer": 1, "explain": "else là đường đi cuối cùng, chỉ chạy khi không nhánh nào phía trên đúng."}],
    "if-else cho điều kiện đúng/sai, switch cho nhiều giá trị cụ thể, 3 ngôi cho lựa chọn ngắn."))

LESSONS.append(L(4, "I", "Vòng lặp (for, while, do-while, break, continue)",
    ["Vòng lặp là cách bảo máy tính: việc này lặp lại 100 lần, bạn làm hộ mình nhé, mình khỏi gõ 100 lần.",
     "for dùng khi biết trước số lần lặp. while dùng khi chỉ biết điều kiện dừng, chưa biết lặp bao nhiêu lần.",
     "do-while giống while nhưng làm trước một lần rồi mới hỏi điều kiện, hợp khi muốn chạy ít nhất một lần.",
     "break là nút thoát khẩn cấp: gặp là dừng vòng lặp ngay. continue là bỏ qua phần còn lại, nhảy sang lần lặp sau.",
     "Vòng lặp vô hạn là lỗi kinh điển: quên tăng biến đếm thì máy chạy mãi không dừng."],
    "for (khởi tạo; điều kiện; bước nhảy) { ... }. while (điều kiện) { ... }. do { ... } while (điều kiện); — nhớ dấu ; cuối. break thoát khỏi vòng lặp gần nhất, continue sang lần lặp kế tiếp. Vòng lặp lồng nhau: vòng trong chạy hết mỗi lần vòng ngoài tăng 1.",
    "Bài toán: nhập n, tính tổng 1 + 2 + ... + n và đếm có bao nhiêu số chẵn trong đoạn đó.",
    ["n = 10", "i = 1: sum = 1, 1 lẻ", "i = 2: sum = 3, 2 chẵn -> dem = 1", "i = 3: sum = 6", "i = 4: sum = 10, dem = 2", "... cứ thế tới i = 10", "Kết quả: sum = 55, dem = 5"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    long long sum = 0;\n    int dem = 0;\n    for (int i = 1; i <= n; i++) {\n        sum += i;\n        if (i % 2 == 0) dem++;\n    }\n    cout << sum << '\\n' << dem << '\\n';\n    return 0;\n}\n",
    "10",
    ["Quên tăng biến đếm trong while gây vòng lặp vô hạn.",
     "Lỗi off-by-one: i < n và i <= n khác nhau một lần lặp, kiểm tra kỹ đề.",
     "Dùng break nhầm chỗ: break chỉ thoát vòng lặp gần nhất, không thoát cả hai vòng lồng nhau."],
    [{"q": "Biết trước lặp đúng n lần thì dùng vòng lặp nào tiện nhất?", "options": ["while", "for", "do-while", "goto"], "answer": 1, "explain": "for gom khởi tạo, điều kiện, bước nhảy vào một chỗ, rõ ràng nhất khi biết số lần lặp."},
     {"q": "break trong vòng lặp có tác dụng gì?", "options": ["Bỏ qua lần lặp hiện tại", "Thoát khỏi vòng lặp ngay lập tức", "Tạm dừng chương trình", "Quay lại đầu vòng lặp"], "answer": 1, "explain": "break thoát hẳn khỏi vòng lặp gần nhất; continue mới là bỏ qua lần lặp hiện tại."},
     {"q": "do-while khác while ở điểm nào?", "options": ["Không khác gì", "do-while chạy thân ít nhất một lần", "do-while không có điều kiện", "while chạy nhanh hơn"], "answer": 1, "explain": "do-while kiểm tra điều kiện sau khi chạy thân, nên thân chạy ít nhất một lần."},
     {"q": "Tổng 1+2+...+100 bằng bao nhiêu?", "options": ["5000", "5050", "10000", "4950"], "answer": 1, "explain": "Công thức n(n+1)/2 = 100·101/2 = 5050."}],
    "for khi biết số lần, while khi biết điều kiện dừng. Luôn kiểm tra biến đếm có tăng không."))

LESSONS.append(L(5, "I", "Hàm (khai báo, tham trị/tham chiếu, phạm vi biến)",
    ["Hàm là cách đóng gói một việc nhỏ thành một cái máy: bỏ nguyên liệu vào, nhận kết quả ra, khỏi làm lại từ đầu.",
     "Ví dụ tính ƯCLN: viết một lần thành hàm gcd(a, b), chỗ nào cần thì gọi, code chính gọn như một dàn ý.",
     "Tham trị là đưa bản photocopy: hàm sửa bản sao, bản gốc ngoài kia không đổi. Tham chiếu (&) là đưa bản gốc: sửa trong hàm là đổi luôn ngoài hàm.",
     "Biến khai báo trong hàm chỉ sống trong hàm đó, ra khỏi hàm là biến mất. Biến toàn cục thì sống khắp nơi, nhưng dùng nhiều dễ rối.",
     "Hàm phải khai báo trước khi dùng, hoặc viết nguyên mẫu (prototype) ở trên, định nghĩa ở dưới."],
    "Khai báo: kiểu_trả_về tên_hàm(tham_số) { ... return giá_trị; }. void là hàm không trả về gì. Tham trị: void f(int x) — x là bản sao. Tham chiếu: void f(int &x) — x là chính biến gốc. Đệ quy: hàm gọi chính nó, phải có điều kiện dừng. Biến cục bộ chỉ tồn tại trong khối { } của nó.",
    "Bài toán: nhập a, b. Dùng hàm tính ƯCLN (Euclid đệ quy) và in ra số lớn hơn trong hai số.",
    ["a = 12, b = 18", "gcd(12, 18): 12 % 18? Đổi vai: gcd(18, 12)", "gcd(18, 12): 18 % 12 = 6 -> gcd(12, 6)", "gcd(12, 6): 12 % 6 = 0 -> gcd(6, 0) = 6", "ƯCLN = 6, số lớn hơn là 18"],
    "#include <bits/stdc++.h>\nusing namespace std;\nlong long gcd_ll(long long a, long long b) {\n    if (b == 0) return a;\n    return gcd_ll(b, a % b);\n}\nlong long max_ll(long long a, long long b) {\n    return a > b ? a : b;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long a, b;\n    if (!(cin >> a >> b)) return 0;\n    cout << gcd_ll(a, b) << '\\n';\n    cout << max_ll(a, b) << '\\n';\n    return 0;\n}\n",
    "12 18",
    ["Quên return trong hàm có kiểu trả về: kết quả là rác.",
     "Đệ quy không có điều kiện dừng gây tràn ngăn xếp (stack overflow).",
     "Nhầm tham trị với tham chiếu: muốn hàm đổi giá trị gốc mà quên dấu &."],
    [{"q": "Tham chiếu (int &x) khác tham trị (int x) ở điểm nào?", "options": ["Không khác", "Tham chiếu sửa được biến gốc, tham trị chỉ sửa bản sao", "Tham chiếu chậm hơn", "Tham trị không dùng được với int"], "answer": 1, "explain": "Tham chiếu truyền chính biến gốc nên thay đổi trong hàm ảnh hưởng ra ngoài; tham trị chỉ là bản sao."},
     {"q": "Hàm đệ quy bắt buộc phải có gì?", "options": ["Vòng lặp for", "Điều kiện dừng", "Biến toàn cục", "Hai tham số"], "answer": 1, "explain": "Không có điều kiện dừng, hàm gọi chính nó mãi tới khi tràn ngăn xếp."},
     {"q": "Hàm void khác hàm int ở điểm nào?", "options": ["void chạy nhanh hơn", "void không trả về giá trị", "void không có tham số", "void không gọi được"], "answer": 1, "explain": "void nghĩa là hàm không trả về giá trị nào."},
     {"q": "Biến khai báo trong một hàm thì...", "options": ["Dùng được ở mọi hàm khác", "Chỉ dùng được trong hàm đó", "Tồn tại mãi sau khi hàm kết thúc", "Là biến toàn cục"], "answer": 1, "explain": "Biến cục bộ chỉ sống trong phạm vi khối của nó, ra khỏi hàm là mất."}],
    "Chia bài toán thành hàm nhỏ: mỗi hàm một việc, tên hàm nói rõ việc đó làm gì."))

LESSONS.append(L(6, "I", "Mảng 1 chiều/2 chiều, mảng đánh dấu, string",
    ["Mảng là một dãy hộp xếp liền nhau, đánh số từ 0: muốn lấy hộp thứ i thì gọi a[i], nhanh như chớp.",
     "Mảng 2 chiều là bảng: a[i][j] là ô ở hàng i, cột j, giống như bàn cờ hay bảng điểm của lớp.",
     "Mảng đánh dấu là mẹo hay: thay vì tìm kiếm, ta đánh dấu cnt[x] = true khi thấy x, hỏi có x không chỉ cần nhìn một ô.",
     "string trong C++ là dãy ký tự có thể cộng nối, lấy độ dài bằng .size(), truy cập từng ký tự như mảng.",
     "Nhớ kỹ: chỉ số bắt đầu từ 0, mảng n phần tử thì chỉ số cuối là n-1. Truy cập a[n] là đi lạc sang nhà hàng xóm."],
    "Khai báo: int a[n]; vector<int> a(n); — vector an toàn hơn vì biết kích thước và tự quản lý. Mảng 2 chiều: int a[m][n]; vector<vector<int>> a(m, vector<int>(n)). string s; s.size() độ dài, s[i] ký tự thứ i, s + t nối chuỗi. Mảng đánh dấu: vector<int> cnt(MAX+1, 0); cnt[x]++ mỗi khi gặp x.",
    "Bài toán: nhập n và n số, in ra số lớn nhất, nhỏ nhất; sau đó nhập một từ và in ra từ đảo ngược.",
    ["n = 5, a = [3, 1, 4, 1, 5]", "max: 3 -> 3, 1 -> 3, 4 -> 4, 1 -> 4, 5 -> 5", "min: 3 -> 3, 1 -> 1, 4 -> 1, 1 -> 1, 5 -> 1", "Từ hello đảo ngược: o l l e h"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<long long> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    long long mx = a[0], mn = a[0];\n    for (int i = 1; i < n; i++) {\n        mx = max(mx, a[i]);\n        mn = min(mn, a[i]);\n    }\n    cout << mx << '\\n' << mn << '\\n';\n    string s;\n    cin >> s;\n    reverse(s.begin(), s.end());\n    cout << s << '\\n';\n    return 0;\n}\n",
    "5\n3 1 4 1 5\nhello",
    ["Truy cập a[n] khi mảng chỉ có n phần tử (chỉ số 0..n-1): lỗi tràn mảng.",
     "Khởi tạo max = 0 khi mảng toàn số âm: max sai. Hãy khởi tạo max = a[0].",
     "Khai báo mảng tĩnh quá lớn trên stack (int a[10000000]) gây tràn stack: dùng vector."],
    [{"q": "Mảng n phần tử thì chỉ số hợp lệ là?", "options": ["1..n", "0..n-1", "0..n", "1..n-1"], "answer": 1, "explain": "C++ đánh chỉ số từ 0, mảng n phần tử có chỉ số 0 tới n-1."},
     {"q": "Muốn đếm số lần xuất hiện của các giá trị nhỏ (0..100) thì dùng gì nhanh nhất?", "options": ["Sắp xếp rồi đếm", "Mảng đánh dấu cnt[x]++", "Tìm tuyến tính mỗi lần", "Dùng map cho mọi bài"], "answer": 1, "explain": "Mảng đánh dấu cho phép đếm trong O(1) mỗi lần gặp, tổng O(n)."},
     {"q": "s.size() với string s trả về gì?", "options": ["Ký tự đầu tiên", "Độ dài chuỗi", "Ký tự cuối", "Chuỗi đảo ngược"], "answer": 1, "explain": ".size() trả về số ký tự của chuỗi."},
     {"q": "vector<int> a(n) khác int a[n] ở điểm nào?", "options": ["vector chậm hơn hẳn", "vector quản lý kích thước linh hoạt, an toàn hơn", "vector không truy cập được a[i]", "Không khác gì"], "answer": 1, "explain": "vector biết kích thước của mình, có thể thay đổi kích thước và tránh nhiều lỗi mảng tĩnh."}],
    "Chỉ số bắt đầu từ 0. Đếm tần suất giá trị nhỏ: mảng đánh dấu là nhanh nhất."))

LESSONS.append(L(7, "I", "Các hàm xử lý chuỗi",
    ["Chuỗi là dãy ký tự, và C++ cho sẵn cả một bộ đồ nghề để xử lý nó: đếm, tìm, cắt, nối, đổi hoa thường.",
     "Ví dụ đếm nguyên âm trong một từ: duyệt từng ký tự, gặp a e i o u thì tăng biến đếm lên một.",
     "Muốn đổi chữ thường thành chữ hoa: toupper(c). Muốn biết có phải chữ cái không: isalpha(c). Muốn biết có phải số không: isdigit(c).",
     "Tìm chuỗi con dùng s.find(t): trả về vị trí đầu tiên, hoặc string::npos nếu không thấy.",
     "Chuỗi có khoảng trắng thì phải đọc bằng getline, còn cin >> s chỉ đọc được một từ."],
    "string s; s.size(), s[i], s + t (nối), s.substr(pos, len) (cắt), s.find(t) (tìm, trả string::npos nếu không thấy), s.erase(pos, len), s.insert(pos, t). Hàm ký tự trong <cctype>: toupper, tolower, isalpha, isdigit, isspace. getline(cin, s) đọc cả dòng.",
    "Bài toán: nhập một dòng (có thể có khoảng trắng), đếm số nguyên âm và in ra dòng viết hoa toàn bộ.",
    ["Dòng: \"Hello World\"", "Duyệt: H(không) e(nguyên âm, dem=1) l l o(dem=2) space W o(dem=3) r l d", "Số nguyên âm = 3", "Viết hoa: HELLO WORLD"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    string s;\n    getline(cin, s);\n    if (s.empty()) getline(cin, s);\n    int dem = 0;\n    string up = s;\n    for (size_t i = 0; i < s.size(); i++) {\n        char c = tolower((unsigned char)s[i]);\n        if (c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u') dem++;\n        up[i] = toupper((unsigned char)s[i]);\n    }\n    cout << dem << '\\n' << up << '\\n';\n    return 0;\n}\n",
    "Hello World",
    ["Dùng cin >> s để đọc dòng có khoảng trắng: chỉ đọc được từ đầu tiên.",
     "So sánh kết quả find với -1 thay vì string::npos.",
     "Quên ép (unsigned char) khi dùng toupper với ký tự có dấu có thể gây lỗi."],
    [{"q": "Đọc cả dòng có khoảng trắng thì dùng gì?", "options": ["cin >> s", "getline(cin, s)", "cin.get(s)", "scanf(\"%s\")"], "answer": 1, "explain": "getline đọc trọn dòng kể cả khoảng trắng; cin >> s dừng ở khoảng trắng đầu tiên."},
     {"q": "s.find(t) trả về gì khi không tìm thấy t?", "options": ["-1", "0", "string::npos", "Chuỗi rỗng"], "answer": 2, "explain": "find trả về string::npos (một hằng rất lớn) khi không tìm thấy."},
     {"q": "Hàm nào đổi ký tự thành chữ hoa?", "options": ["tolower", "toupper", "isupper", "toupper chỉ dùng cho string"], "answer": 1, "explain": "toupper(c) trả về dạng chữ hoa của ký tự c."},
     {"q": "s.substr(2, 3) có nghĩa là gì?", "options": ["Lấy 3 ký tự từ vị trí 2", "Lấy 2 ký tự từ vị trí 3", "Xóa 3 ký tự", "Tìm chuỗi dài 3"], "answer": 0, "explain": "substr(pos, len) cắt len ký tự bắt đầu từ vị trí pos."}],
    "Chuỗi có khoảng trắng: getline. Tìm không thấy: so với string::npos, đừng so với -1."))

# ---------------------------------------------------------------- Part II
LESSONS.append(L(8, "II", "Chia hết (GCD Euclid, LCM, đếm ước O(sqrt N))",
    ren_narration("bai2", 8),
    "a chia hết cho b nếu a % b == 0. ƯCLN(a,b): thuật toán Euclid — gcd(a,b) = gcd(b, a%b), dừng khi b = 0, độ phức tạp O(log). BCNN(a,b) = a / gcd(a,b) * b (chia trước để tránh tràn). Đếm ước của n: duyệt i tới sqrt(n), mỗi i là ước thì n/i cũng là ước, O(sqrt n).",
    "Bài toán: cho a, b. Tính ƯCLN, BCNN và số lượng ước của a.",
    ["a = 12, b = 18", "gcd(12, 18) -> gcd(18, 12) -> gcd(12, 6) -> gcd(6, 0) = 6",
     "BCNN = 12 / 6 * 18 = 36", "Ước của 12: duyệt i = 1..3 (sqrt 12 ~ 3.46)",
     "i=1: 12%1=0 -> ước 1 và 12", "i=2: 12%2=0 -> ước 2 và 6", "i=3: 12%3=0 -> ước 3 và 4", "Tổng 6 ước"],
    "#include <bits/stdc++.h>\nusing namespace std;\nlong long gcd_ll(long long a, long long b) {\n    while (b != 0) { long long r = a % b; a = b; b = r; }\n    return a;\n}\nint demUoc(long long n) {\n    int dem = 0;\n    for (long long i = 1; i * i <= n; i++) {\n        if (n % i == 0) dem += (i * i == n) ? 1 : 2;\n    }\n    return dem;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long a, b;\n    if (!(cin >> a >> b)) return 0;\n    long long g = gcd_ll(a, b);\n    cout << g << '\\n';\n    cout << a / g * b << '\\n';\n    cout << demUoc(a) << '\\n';\n    return 0;\n}\n",
    "12 18",
    ["Tính BCNN bằng a * b / gcd: a*b tràn long long trước khi chia. Chia trước: a / gcd * b.",
     "Đếm ước bằng vòng lặp tới n: quá chậm với n tới 10^12, chỉ lặp tới sqrt(n).",
     "Quên trường hợp i*i == n (số chính phương) thì đếm trùng ước."],
    ren_quiz("2", 6),
    "Euclid: gcd(a,b) = gcd(b, a%b). BCNN chia trước nhân sau. Đếm ước chỉ tới căn bậc hai."))

LESSONS.append(L(9, "II", "Số nguyên tố (kiểm tra, sàng Eratosthenes, sàng đoạn [L,R], phân tích thừa số)",
    ren_narration("bai3", 8),
    "Số nguyên tố chỉ có 2 ước là 1 và chính nó. Kiểm tra một số n: thử chia cho i từ 2 tới sqrt(n), O(sqrt n). Sàng Eratosthenes: đánh dấu bội của từng số nguyên tố từ 2 tới n, liệt kê mọi số nguyên tố tới n trong O(n log log n). Sàng đoạn [L,R]: đánh dấu bội trong đoạn bằng các nguyên tố tới sqrt(R). Phân tích thừa số: chia thử cho 2 rồi các số lẻ tới sqrt(n).",
    "Bài toán: nhập n, liệt kê các số nguyên tố tới n và đếm có bao nhiêu số.",
    ["n = 30", "Sàng: gạch bội của 2: 4, 6, 8, ...", "Gạch bội của 3: 9, 15, 21, 27", "Gạch bội của 5: 25", "Còn lại: 2 3 5 7 11 13 17 19 23 29", "Đếm được 10 số nguyên tố"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<bool> isPrime(n + 1, true);\n    if (n >= 0) isPrime[0] = false;\n    if (n >= 1) isPrime[1] = false;\n    for (int i = 2; 1LL * i * i <= n; i++) {\n        if (isPrime[i]) {\n            for (int j = i * i; j <= n; j += i) isPrime[j] = false;\n        }\n    }\n    int dem = 0;\n    for (int i = 2; i <= n; i++) if (isPrime[i]) { cout << i << ' '; dem++; }\n    cout << '\\n' << dem << '\\n';\n    return 0;\n}\n",
    "30",
    ["Coi 1 là số nguyên tố: 1 không phải nguyên tố, cũng không phải hợp số.",
     "Sàng bắt đầu gạch từ i*2 thay vì i*i: vẫn đúng nhưng chậm hơn.",
     "Kiểm tra nguyên tố bằng vòng lặp tới n thay vì sqrt(n): quá chậm với n lớn."],
    ren_quiz("3", 6),
    "Sàng Eratosthenes: gạch bội từ i*i. Kiểm tra một số chỉ cần thử tới căn bậc hai."))

LESSONS.append(L(10, "II", "Phép toán đồng dư (modulo)",
    ren_narration("bai4", 6),
    "Đồng dư là cách làm việc với phần dư: (a + b) % m = ((a % m) + (b % m)) % m, tương tự với trừ và nhân. Quy tắc vàng: lấy mod sau mỗi phép toán để số không bao giờ phình to. Chú ý: số âm trong C++ cho dư âm, ví dụ -3 % 5 = -3, nên chuẩn hóa bằng ((x % m) + m) % m. Chia theo modulo cần nghịch đảo modulo, không chia trực tiếp.",
    "Bài toán: cho a, b, m. Tính (a + b) % m, (a * b) % m và (a - b) % m (chuẩn hóa không âm).",
    ["a = 123456789, b = 987654321, m = 1000000007", "a % m = 123456789, b % m = 987654321",
     "(a+b) % m = 1111111110 % 1000000007 = 111111103",
     "(a*b) % m: nhân bằng __int128 để tránh tràn: 259106859",
     "(a-b) % m = -864197532 -> cộng m -> 135802475"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long a, b, m;\n    if (!(cin >> a >> b >> m)) return 0;\n    long long am = ((a % m) + m) % m;\n    long long bm = ((b % m) + m) % m;\n    cout << (am + bm) % m << '\\n';\n    cout << (long long)((__int128)am * bm % m) << '\\n';\n    cout << (am - bm + m) % m << '\\n';\n    return 0;\n}\n",
    "123456789 987654321 1000000007",
    ["Nhân hai số đã mod m rồi mới mod: tích có thể tới (m-1)^2 ~ 10^18, sát giới hạn long long — dùng __int128 cho chắc.",
     "Quên chuẩn hóa số âm: -3 % 5 trong C++ ra -3, không phải 2.",
     "Chia trực tiếp theo modulo: (a / b) % m sai, phải nhân với nghịch đảo modulo của b."],
    ren_quiz("4", 6),
    "Lấy mod sau mỗi phép toán. Số âm chuẩn hóa bằng ((x % m) + m) % m. Nhân lớn dùng __int128."))

LESSONS.append(L(11, "II", "Lũy thừa nhị phân a^b mod m",
    ren_narration("bai4", 4) + [
     "Tiếp theo là lũy thừa nhị phân, hay còn gọi là bình phương liên tiếp.",
     "Muốn tính 2^10, ta không nhân 2 mười lần. Ta tính 2^1, 2^2, 2^4, 2^8 rồi nhân các mảnh cần thiết: 2^10 = 2^8 * 2^2.",
     "Mỗi lần b chẵn thì bình phương cơ số, b lẻ thì nhân thêm cơ số vào kết quả. Số bước chỉ còn O(log b).",
     "Bài này là chìa khóa cho mọi bài số học lớn: tính a^b mod m với b tới 10^18."],
    "Lũy thừa nhị phân: trong khi b > 0: nếu b lẻ thì res = res * a % m; a = a * a % m; b /= 2. Độ phức tạp O(log b). Nhớ lấy mod sau mỗi phép nhân và dùng __int128 nếu m lớn. Trường hợp b = 0 thì kết quả là 1 % m.",
    "Bài toán: tính 2^10 mod 1000.",
    ["a = 2, b = 10, m = 1000, res = 1", "b=10 chẵn: a = 4, b = 5",
     "b=5 lẻ: res = 4, a = 16, b = 2", "b=2 chẵn: a = 256, b = 1",
     "b=1 lẻ: res = 4 * 256 % 1000 = 24, a = 65536 % 1000 = 536, b = 0", "Kết quả 24 (đúng vì 2^10 = 1024)"],
    "#include <bits/stdc++.h>\nusing namespace std;\nlong long modpow(long long a, long long b, long long m) {\n    long long res = 1 % m;\n    a %= m;\n    while (b > 0) {\n        if (b & 1) res = (long long)((__int128)res * a % m);\n        a = (long long)((__int128)a * a % m);\n        b >>= 1;\n    }\n    return res;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long a, b, m;\n    if (!(cin >> a >> b >> m)) return 0;\n    cout << modpow(a, b, m) << '\\n';\n    return 0;\n}\n",
    "2 10 1000",
    ["Nhân trực tiếp a*b trong vòng lặp rồi mới mod: tràn long long khi m gần 10^9.",
     "Quên a %= m ngay từ đầu: a có thể lớn hơn m nhiều lần.",
     "Dùng pow() của <cmath>: trả về số thực, sai số lớn, không dùng cho modulo."],
    [{"q": "Độ phức tạp của lũy thừa nhị phân tính a^b mod m là?", "options": ["O(b)", "O(log b)", "O(1)", "O(b log b)"], "answer": 1, "explain": "Mỗi bước b giảm một nửa (b /= 2) nên chỉ cần O(log b) bước."},
     {"q": "2^10 mod 1000 bằng bao nhiêu?", "options": ["1024", "24", "0", "100"], "answer": 1, "explain": "2^10 = 1024, 1024 mod 1000 = 24."},
     {"q": "Khi b lẻ trong lũy thừa nhị phân, ta làm gì?", "options": ["Bỏ qua", "Nhân cơ số vào kết quả res", "Bình phương kết quả", "Chia kết quả cho 2"], "answer": 1, "explain": "Bit 1 của b có nghĩa là lũy thừa a^(2^k) này được nhân vào kết quả."},
     {"q": "a^0 mod m (với m > 1) bằng bao nhiêu?", "options": ["0", "a", "1 % m", "m"], "answer": 2, "explain": "Mọi số mũ 0 đều bằng 1, lấy mod m được 1 % m."}],
    "b chẵn: bình phương cơ số. b lẻ: nhân thêm vào kết quả. Mỗi bước b giảm một nửa."))

LESSONS.append(L(12, "II", "Số lớn BigNum bằng string",
    ren_narration("bai5", 8),
    "Số có thể dài tới hàng nghìn chữ số, không vừa kiểu dữ liệu nào. Cách làm: lưu số dưới dạng chuỗi, cộng trừ nhân như cách ta tính tay ở tiểu học: cộng từ phải sang trái, nhớ phần dư. Cộng hai số lớn: cộng từng chữ số cùng vị trí cộng với số nhớ. Nhân số lớn với số nhỏ: nhân từng chữ số với số nhỏ, nhớ phần dư. So sánh số lớn: dài hơn thì lớn hơn, dài bằng thì so từng chữ số từ trái sang.",
    "Bài toán: cộng hai số nguyên không âm rất lớn (mỗi số tới 1000 chữ số).",
    ["a = 999, b = 1 (đảo ngược để cộng từ phải sang)", "Hàng đơn vị: 9 + 1 = 10 -> viết 0, nhớ 1",
     "Hàng chục: 9 + 0 + nhớ 1 = 10 -> viết 0, nhớ 1", "Hàng trăm: 9 + 0 + nhớ 1 = 10 -> viết 0, nhớ 1",
     "Hết chữ số, còn nhớ 1 -> viết thêm 1", "Kết quả đảo ngược lại: 1000"],
    "#include <bits/stdc++.h>\nusing namespace std;\nstring addBig(string a, string b) {\n    string res;\n    int i = (int)a.size() - 1, j = (int)b.size() - 1, nho = 0;\n    while (i >= 0 || j >= 0 || nho) {\n        int s = nho;\n        if (i >= 0) s += a[i--] - '0';\n        if (j >= 0) s += b[j--] - '0';\n        res.push_back(char('0' + s % 10));\n        nho = s / 10;\n    }\n    reverse(res.begin(), res.end());\n    return res;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    string a, b;\n    if (!(cin >> a >> b)) return 0;\n    cout << addBig(a, b) << '\\n';\n    return 0;\n}\n",
    "999999999999999999999 1",
    ["Cộng xong quên đảo ngược chuỗi kết quả: ra số viết ngược.",
     "Quên xử lý số nhớ còn lại sau khi hết chữ số (999 + 1).",
     "Chuyển chuỗi thành số nguyên rồi cộng: tràn ngay với số dài."],
    ren_quiz("5", 6),
    "Số lớn lưu bằng string, tính từ phải sang trái như tính tay, nhớ đảo ngược kết quả."))

# ---------------------------------------------------------------- Part III
LESSONS.append(L(13, "III", "Độ phức tạp thuật toán",
    ren_narration("bai1", 8),
    "Độ phức tạp là cách đếm số phép tính theo n, viết dạng O(...), bỏ hằng số và chỉ giữ phần tăng nhanh nhất. O(1): vài phép tính. O(log n): mỗi bước thu nhỏ một nửa. O(n): duyệt một lần. O(n log n): sắp xếp. O(n^2): hai vòng lặp lồng nhau. Máy tính làm khoảng 10^8 phép tính đơn giản trong một giây: ước lượng số phép tính rồi so với 10^8 để biết thuật toán có kịp không.",
    "Bài toán: với n = 100000, đếm xem vòng lặp một tầng làm bao nhiêu phép tính và ước lượng thời gian.",
    ["n = 100000", "Một vòng lặp: 10^5 phép tính", "10^5 / 10^8 = 0.001 giây: chạy kịp",
     "Hai vòng lặp lồng nhau: 10^10 phép tính", "10^10 / 10^8 = 100 giây: quá thời gian (TLE)",
     "Kết luận: với n = 10^5, chỉ được dùng O(n log n) trở xuống"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    long long n;\n    if (!(cin >> n)) return 0;\n    long long sum = 0;\n    for (long long i = 1; i <= n; i++) sum += i;\n    cout << sum << '\\n';\n    cout << n << '\\n';\n    cout << n * n << '\\n';\n    return 0;\n}\n",
    "100000",
    ["Nhầm O(n^2) với O(2n): hằng số bị bỏ, O(2n) chính là O(n).",
     "Chỉ nhìn n nhỏ khi test mà quên giới hạn thật: n = 10^5 thì O(n^2) là 10^10 phép tính.",
     "Quên chi phí ẩn: sort là O(n log n), gọi trong vòng lặp sẽ nhân thêm."],
    ren_quiz("1", 6),
    "Máy tính ~10^8 phép/giây. Nhân số lần lặp với việc trong mỗi lần lặp rồi so với 10^8."))

LESSONS.append(L(14, "III", "STL cơ bản (vector, pair/struct, sort/comparator, set/multiset)",
    ["STL là kho đồ nghề có sẵn của C++: dùng đúng đồ thì code ngắn, nhanh và ít lỗi.",
     "vector là mảng động: push_back thêm vào cuối, size() biết độ dài, sort(a.begin(), a.end()) sắp xếp.",
     "pair gom hai giá trị thành một cặp: first, second. Rất hợp để lưu (giá trị, vị trí) hay (điểm, tên).",
     "set giữ các phần tử khác nhau và luôn sắp xếp, tìm kiếm O(log n). multiset cho phép trùng lặp.",
     "sort với comparator tự viết cho phép sắp xếp theo ý mình: điểm cao trước, điểm bằng thì tên trước."],
    "vector<T>: push_back, pop_back, size, a[i]. pair<T1,T2> {first, second}; make_pair(a,b). sort(first, last, cmp) với cmp(a,b) trả true khi a đứng trước b. set<T>: insert, erase, find, count — các phần tử phân biệt, có thứ tự. multiset<T>: cho trùng. map sẽ học kỹ ở bài 15.",
    "Bài toán: nhập n số, in ra dãy đã sắp xếp tăng dần và dãy các số phân biệt.",
    ["n = 6, a = [4, 2, 4, 1, 2, 3]", "sort: [1, 2, 2, 3, 4, 4]",
     "Đưa vào set: {1, 2, 3, 4} (trùng bị loại, tự sắp xếp)", "Số phân biệt: 4"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<int> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    sort(a.begin(), a.end());\n    for (int x : a) cout << x << ' ';\n    cout << '\\n';\n    set<int> s(a.begin(), a.end());\n    for (int x : s) cout << x << ' ';\n    cout << '\\n' << s.size() << '\\n';\n    return 0;\n}\n",
    "6\n4 2 4 1 2 3",
    ["Dùng set khi cần giữ phần tử trùng: set loại trùng, phải dùng multiset.",
     "Comparator viết sai (không thỏa tính bắc cầu) làm sort cho kết quả lạ hoặc crash.",
     "Truyền vector lớn vào hàm theo tham trị: sao chép cả vector, rất chậm — truyền const vector<int>&."],
    [{"q": "Muốn lưu các số phân biệt và luôn có thứ tự thì dùng gì?", "options": ["vector", "set", "multiset", "queue"], "answer": 1, "explain": "set tự loại trùng và giữ các phần tử theo thứ tự tăng dần."},
     {"q": "pair<int, string> p = {8, \"An\"}; muốn lấy tên thì dùng gì?", "options": ["p.first", "p.second", "p.name", "p[1]"], "answer": 1, "explain": "pair.first là thành phần thứ nhất (8), pair.second là thành phần thứ hai (\"An\")."},
     {"q": "sort(a.begin(), a.end()) sắp xếp theo thứ tự nào?", "options": ["Giảm dần", "Tăng dần", "Ngẫu nhiên", "Theo thứ tự nhập"], "answer": 1, "explain": "Mặc định sort sắp xếp tăng dần; muốn giảm dần dùng greater<int>() hoặc comparator."},
     {"q": "Độ phức tạp tìm kiếm trong set là?", "options": ["O(1)", "O(log n)", "O(n)", "O(n log n)"], "answer": 1, "explain": "set cài bằng cây cân bằng nên tìm, thêm, xóa đều O(log n)."}],
    "vector + sort là bộ đôi cơ bản nhất. set: phân biệt + có thứ tự. multiset: được trùng."))

LESSONS.append(L(15, "III", "Map và Pair",
    ["Chào bạn! Hôm nay là bài quan trọng nhất của phần STL: Map và Pair.",
     "Hãy tưởng tượng pair là một chiếc cặp đựng hai thứ: ví dụ (tên, điểm) hay (hàng, cột). Hai thứ đi cùng nhau, không lạc mất nhau.",
     "map là một cuốn từ điển: tra từ khóa (key) thì ra ngay giá trị (value). Muốn biết bạn An được mấy điểm? Tra map[\"An\"] là có, khỏi lục cả danh sách.",
     "Bẫy lớn nhất của map: viết map[\"Lan\"] khi Lan chưa có trong map, C++ sẽ tự tạo một mục Lan với giá trị 0. Tra cứu vô tình thành thêm mới!",
     "Vì vậy khi chỉ muốn tra cứu, hãy dùng find() hoặc count() để kiểm tra trước, đừng dùng operator[] bừa bãi.",
     "Hôm nay thầy dạy 6 mẫu ứng dụng kinh điển: đếm tần suất, nén số, đếm cặp/đoạn con tổng K, quét đoạn, và Dijkstra với map. Học xong bài này, rất nhiều bài khó sẽ trở nên dễ."],
    "pair<T1, T2>: .first, .second; make_pair(a, b); có thể dùng làm key của map (so sánh theo từng thành phần). map<K, V>: cây đỏ-đen, các key có thứ tự, thao tác O(log n). unordered_map<K, V>: bảng băm, trung bình O(1), không có thứ tự, cần hàm băm tốt (tránh bị hack băm). operator[]: nếu key chưa có sẽ tạo mới với giá trị mặc định — chỉ dùng khi muốn thêm/cập nhật. find(key) trả iterator hoặc end(); count(key) trả 0/1. 6 mẫu ứng dụng: (1) Đếm tần suất: map<x,int> cnt; cnt[x]++. (2) Nén số (coordinate compression): sort + unique rồi map giá trị -> chỉ số. (3) Đếm cặp tổng K: duyệt a[i], cần K - a[i] đã xuất hiện bao nhiêu lần trong map. (4) Đếm đoạn con tổng K: tiền tố + map đếm số lần xuất hiện của prefix - K. (5) Quét đoạn (sweep line): map lưu sự kiện tại các mốc. (6) Dijkstra: map/dist + priority_queue lưu (khoảng cách, đỉnh).",
    "Bài toán: nhập n số. Đếm tần suất mỗi số bằng map, in ra số xuất hiện nhiều nhất và số lần xuất hiện; đồng thời minh họa map với khóa pair.",
    ["n = 8, a = [1, 2, 2, 3, 3, 3, 4, 4]", "cnt: {1:1, 2:2, 3:3, 4:2}",
     "Duyệt map: số 1 xuất hiện 1 lần, số 2 xuất hiện 2 lần, số 3 xuất hiện 3 lần, số 4 xuất hiện 2 lần",
     "Số xuất hiện nhiều nhất: 3 (3 lần)", "Map khóa pair: mp[{1,2}] = 10 minh họa lưu giá trị theo cặp khóa",
     "Tra cứu an toàn: mp.find({9,9}) == mp.end() nên không tự tạo phần tử"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<int> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    // (1) Dem tan suat bang map\n    map<int, int> cnt;\n    for (int x : a) cnt[x]++;\n    int best = a[0], bestCnt = 0;\n    for (auto &p : cnt) {\n        cout << p.first << ' ' << p.second << '\\n';\n        if (p.second > bestCnt) { bestCnt = p.second; best = p.first; }\n    }\n    cout << best << ' ' << bestCnt << '\\n';\n    // Map voi khoa pair + tra cuu an toan bang find()\n    map<pair<int,int>, int> mp;\n    mp[{1, 2}] = 10;\n    auto it = mp.find({9, 9});\n    cout << (it == mp.end() ? -1 : it->second) << '\\n';\n    cout << (long long)mp.size() << '\\n';\n    // unordered_map: dem tan suat trung binh O(1)\n    unordered_map<int,int> um;\n    for (int x : a) um[x]++;\n    cout << um[3] << '\\n';\n    return 0;\n}\n",
    "8\n1 2 2 3 3 3 4 4",
    ["Dùng map[key] để tra cứu khi key chưa tồn tại: tự tạo phần tử 0, làm sai đếm và tăng kích thước map. Dùng find()/count() để tra cứu.",
     "Dùng unordered_map với key tự định nghĩa mà không viết hàm băm: lỗi biên dịch.",
     "Quên rằng map duyệt theo thứ tự key tăng dần, còn unordered_map thì không có thứ tự.",
     "Đếm đoạn con tổng K bằng hai vòng lặp O(n^2) trong khi map + tổng tiền tố làm được O(n)."],
    [{"q": "map<string,int> diem; diem[\"Lan\"] khi Lan chưa có trong map sẽ làm gì?", "options": ["Báo lỗi", "Tự tạo Lan với giá trị 0", "Trả về -1", "Không làm gì"], "answer": 1, "explain": "operator[] của map tự tạo phần tử với giá trị mặc định (0 với int) nếu key chưa tồn tại — đây là cái bẫy kinh điển."},
     {"q": "Muốn tra cứu key có tồn tại không mà không tạo mới thì dùng gì?", "options": ["map[key]", "map.find(key) hoặc map.count(key)", "map.at(key) luôn an toàn", "map.insert(key)"], "answer": 1, "explain": "find() trả về end() nếu không thấy, count() trả 0/1, cả hai đều không tạo phần tử mới."},
     {"q": "pair<int,int> p = {3, 5}; p.first và p.second là gì?", "options": ["5 và 3", "3 và 5", "3 và 3", "Lỗi biên dịch"], "answer": 1, "explain": "first là thành phần thứ nhất (3), second là thành phần thứ hai (5)."},
     {"q": "Đếm số đoạn con có tổng bằng K nhanh nhất bằng cách nào?", "options": ["Hai vòng lặp O(n^2)", "Tổng tiền tố + map đếm số lần xuất hiện của prefix - K, O(n)", "Sắp xếp rồi đếm", "Dùng set"], "answer": 1, "explain": "Đoạn (l..r) tổng K khi prefix[r] - prefix[l-1] = K, nên đếm số lần prefix - K đã xuất hiện trong map."},
     {"q": "map và unordered_map khác nhau chính ở điểm nào?", "options": ["map nhanh hơn mọi trường hợp", "map có thứ tự key (O(log n)), unordered_map trung bình O(1) nhưng không có thứ tự", "unordered_map không lưu được int", "map không dùng được với string"], "answer": 1, "explain": "map là cây đỏ-đen có thứ tự, O(log n); unordered_map là bảng băm, trung bình O(1) nhưng không đảm bảo thứ tự."},
     {"q": "Nén số (coordinate compression) dùng map để làm gì?", "options": ["Sắp xếp mảng", "Ánh xạ mỗi giá trị khác nhau thành chỉ số nhỏ 0..m-1", "Đếm tần suất", "Tìm số lớn nhất"], "answer": 1, "explain": "Sort + unique rồi map giá trị -> chỉ số giúp đưa giá trị lớn về miền nhỏ để dùng mảng đánh dấu/DP."}],
    "Bẫy operator[]: tra cứu dùng find()/count(). Đếm tần suất: map. Đếm đoạn con tổng K: tiền tố + map."))

# ---------------------------------------------------------------- Part IV
LESSONS.append(L(16, "IV", "Prefix Sum và Difference Array",
    ["Thầy đố bạn: mảng có 100000 số, đề hỏi tổng của 100000 đoạn khác nhau. Cộng từng đoạn thì chết, có cách nào nhanh hơn không?",
     "Có! Tính trước tổng tiền tố: pref[i] là tổng từ đầu tới i. Tổng đoạn [l, r] chỉ là pref[r] - pref[l-1], một phép trừ duy nhất.",
     "Ví dụ đi chợ: bạn ghi tổng tiền tích lũy sau mỗi món, muốn biết từ món 3 tới món 5 hết bao nhiêu thì lấy tổng tới món 5 trừ tổng tới món 2.",
     "Mảng hiệu (difference array) là anh em của tổng tiền tố: muốn cộng v vào cả đoạn [l, r], chỉ cần diff[l] += v, diff[r+1] -= v, rồi tính tiền tố một lần.",
     "Hai kỹ thuật này là nền của rất nhiều bài tối ưu: cứ thấy truy vấn đoạn là nghĩ tới tiền tố."],
    "Tổng tiền tố: pref[0] = 0, pref[i] = pref[i-1] + a[i]. Tổng đoạn [l, r] = pref[r] - pref[l-1], O(1) mỗi truy vấn sau O(n) tiền xử lý. Mảng hiệu: để cộng v vào đoạn [l, r], làm diff[l] += v, diff[r+1] -= v; sau cùng tính tiền tố của diff để được mảng kết quả. Chú ý chỉ số 1-based hay 0-based, và dùng long long cho tổng.",
    "Bài toán: mảng [1,2,3,4,5], hỏi tổng đoạn [1,3] và [2,5] (chỉ số 1-based).",
    ["a = [1, 2, 3, 4, 5]", "pref = [0, 1, 3, 6, 10, 15]",
     "Tổng [1,3] = pref[3] - pref[0] = 6 - 0 = 6", "Tổng [2,5] = pref[5] - pref[1] = 15 - 1 = 14"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n, q;\n    if (!(cin >> n >> q)) return 0;\n    vector<long long> a(n + 1), pref(n + 1, 0);\n    for (int i = 1; i <= n; i++) { cin >> a[i]; pref[i] = pref[i - 1] + a[i]; }\n    for (int i = 0; i < q; i++) {\n        int l, r;\n        cin >> l >> r;\n        cout << pref[r] - pref[l - 1] << '\\n';\n    }\n    return 0;\n}\n",
    "5 2\n1 2 3 4 5\n1 3\n2 5",
    ["Nhầm chỉ số: tổng [l, r] 1-based là pref[r] - pref[l-1], không phải pref[r] - pref[l].",
     "Dùng int cho tổng tiền tố khi tổng vượt 2·10^9: tràn số.",
     "Cộng từng đoạn cho mỗi truy vấn: O(n) mỗi truy vấn, quá chậm khi q lớn."],
    [{"q": "Tổng đoạn [l, r] (1-based) tính từ tổng tiền tố pref như thế nào?", "options": ["pref[r] - pref[l]", "pref[r] - pref[l-1]", "pref[r] + pref[l]", "pref[l] - pref[r]"], "answer": 1, "explain": "pref[r] là tổng tới r, pref[l-1] là tổng tới trước l, trừ nhau còn đúng đoạn [l, r]."},
     {"q": "Muốn cộng v vào cả đoạn [l, r] bằng mảng hiệu thì làm gì?", "options": ["Cộng v vào mọi phần tử đoạn", "diff[l] += v; diff[r+1] -= v", "diff[l] -= v; diff[r+1] += v", "Chỉ diff[l] += v"], "answer": 1, "explain": "Cộng tại l bắt đầu hiệu ứng, trừ tại r+1 kết thúc hiệu ứng; tiền tố của diff cho kết quả."},
     {"q": "Độ phức tạp trả lời một truy vấn tổng đoạn sau khi tính tiền tố là?", "options": ["O(n)", "O(log n)", "O(1)", "O(n log n)"], "answer": 2, "explain": "Một phép trừ duy nhất, O(1)."},
     {"q": "Tổng tiền tố của mảng rỗng (pref[0]) nên bằng bao nhiêu?", "options": ["a[1]", "0", "Không xác định", "1"], "answer": 1, "explain": "pref[0] = 0 giúp công thức pref[r] - pref[l-1] đúng cả khi l = 1."}],
    "Truy vấn tổng đoạn: tiền tố. Cập nhật đoạn: mảng hiệu. Nhớ pref[0] = 0."))

LESSONS.append(L(17, "IV", "Binary Search (lower_bound/upper_bound, chặt nhị phân theo kết quả)",
    ["Bạn đã bao giờ chơi trò đoán số chưa? Bạn đoán 50, người ta bảo nhỏ hơn, bạn đoán 25... Mỗi lần đoán, khoảng còn lại giảm một nửa.",
     "Đó chính là tìm kiếm nhị phân: mảng đã sắp xếp, so sánh với phần tử giữa, bỏ đi một nửa không thể chứa đáp án.",
     "lower_bound tìm vị trí đầu tiên >= x, upper_bound tìm vị trí đầu tiên > x. Hai hàm này có sẵn trong STL, chạy O(log n).",
     "Chặt nhị phân theo kết quả còn mạnh hơn: không tìm trong mảng mà tìm trong miền đáp án. Ví dụ tìm số nhỏ nhất thỏa điều kiện, kiểm tra giữa đúng/sai rồi thu hẹp.",
     "Điều kiện tiên quyết: tính đơn điệu — nếu x thỏa thì mọi số lớn hơn x cũng thỏa (hoặc ngược lại)."],
    "Binary search trên mảng đã sắp xếp: l = 0, r = n-1; trong khi l <= r: mid = (l+r)/2; so sánh a[mid] với x. lower_bound(a.begin(), a.end(), x) trả iterator tới phần tử đầu tiên >= x. upper_bound tương tự với > x. Chặt nhị phân đáp án: tìm min x thỏa f(x) đúng, với f đơn điệu: l = lo, r = hi, ans; trong khi l <= r: mid; nếu f(mid) đúng thì ans = mid, r = mid - 1; ngược lại l = mid + 1. Cẩn thận tràn khi tính mid: mid = l + (r - l) / 2.",
    "Bài toán: mảng [1,3,5,7,9], tìm vị trí đầu tiên >= 3 (lower_bound).",
    ["a = [1, 3, 5, 7, 9], x = 3, l = 0, r = 4", "mid = 2, a[2] = 5 >= 3 -> r = 1",
     "mid = 0, a[0] = 1 < 3 -> l = 1", "mid = 1, a[1] = 3 >= 3 -> r = 0",
     "l > r, dừng. Vị trí tìm được: 1 (0-based), giá trị 3"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n, x;\n    if (!(cin >> n >> x)) return 0;\n    vector<int> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    auto it = lower_bound(a.begin(), a.end(), x);\n    if (it == a.end()) cout << -1 << '\\n';\n    else cout << (it - a.begin()) << ' ' << *it << '\\n';\n    return 0;\n}\n",
    "5 3\n1 3 5 7 9\n3",
    ["Quên sắp xếp mảng trước khi binary search: kết quả sai hoàn toàn.",
     "Tính mid = (l + r) / 2 khi l, r lớn: tràn int. Dùng l + (r - l) / 2.",
     "Chặt nhị phân khi hàm kiểm tra không đơn điệu: đáp án sai."],
    [{"q": "Điều kiện bắt buộc để dùng binary search trên mảng là gì?", "options": ["Mảng có số chẵn phần tử", "Mảng đã sắp xếp", "Mảng không có số trùng", "Mảng toàn số dương"], "answer": 1, "explain": "Binary search dựa vào thứ tự để loại một nửa mỗi bước, nên mảng phải sắp xếp trước."},
     {"q": "lower_bound(a, x) trả về gì?", "options": ["Phần tử đầu tiên > x", "Phần tử đầu tiên >= x", "Phần tử cuối cùng <= x", "Vị trí của x (hoặc -1)"], "answer": 1, "explain": "lower_bound tìm vị trí đầu tiên có giá trị >= x."},
     {"q": "Độ phức tạp của binary search là?", "options": ["O(n)", "O(log n)", "O(1)", "O(n log n)"], "answer": 1, "explain": "Mỗi bước loại một nửa khoảng tìm kiếm nên chỉ cần O(log n) bước."},
     {"q": "Chặt nhị phân theo kết quả yêu cầu tính chất gì của hàm kiểm tra?", "options": ["Tính đơn điệu", "Tính chẵn lẻ", "Tính liên tục", "Không yêu cầu gì"], "answer": 0, "explain": "Phải đơn điệu (đúng rồi thì các giá trị lớn hơn cũng đúng) mới thu hẹp khoảng được."}],
    "Mảng phải sắp xếp trước. mid = l + (r-l)/2 chống tràn. Chặt đáp án cần tính đơn điệu."))

LESSONS.append(L(18, "IV", "Two Pointers và Sliding Window",
    ["Hai con trỏ là kỹ thuật hai ngón tay cùng trượt trên mảng: một ngón ở đầu, một ngón ở cuối, hoặc cả hai cùng đi từ trái sang phải.",
     "Ví dụ đếm cặp có tổng bằng K trong mảng đã sắp xếp: trái ở đầu, phải ở cuối. Tổng nhỏ quá thì trái tiến, lớn quá thì phải lùi. Mỗi phần tử chỉ được xét một lần.",
     "Sliding window là cửa sổ trượt: giữ một đoạn liên tục thỏa điều kiện, mở rộng bên phải, thu hẹp bên trái khi vi phạm.",
     "Ví dụ đoạn con dài nhất có tổng không vượt S: thêm phần tử phải, nếu tổng vượt S thì dời trái tới khi thỏa lại.",
     "Điểm chung: mỗi con trỏ chỉ đi một chiều, tổng độ phức tạp O(n) thay vì O(n^2)."],
    "Two pointers: l = 0, r = n-1; trong khi l < r: xét a[l] + a[r], điều chỉnh l hoặc r theo kết quả. Sliding window: r mở rộng, duy trì cửa sổ [l, r] thỏa điều kiện; khi vi phạm, tăng l. Cả hai đều O(n) nếu mỗi con trỏ chỉ di chuyển một chiều. Cần mảng đã sắp xếp với two pointers dạng tổng cặp.",
    "Bài toán: mảng [1,2,3,4,5], đếm cặp có tổng bằng 7.",
    ["a = [1, 2, 3, 4, 5], K = 7, l = 0, r = 4", "a[0]+a[4] = 6 < 7 -> l = 1",
     "a[1]+a[4] = 7 -> đếm 1 cặp (2,5), l = 2, r = 3", "a[2]+a[3] = 7 -> đếm 1 cặp (3,4), l = 3, r = 2",
     "l >= r, dừng. Tổng 2 cặp"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    long long k;\n    if (!(cin >> n >> k)) return 0;\n    vector<long long> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    sort(a.begin(), a.end());\n    int l = 0, r = n - 1;\n    long long dem = 0;\n    while (l < r) {\n        long long s = a[l] + a[r];\n        if (s == k) { dem++; l++; r--; }\n        else if (s < k) l++;\n        else r--;\n    }\n    cout << dem << '\\n';\n    return 0;\n}\n",
    "5 7\n1 2 3 4 5",
    ["Quên sắp xếp mảng trước khi dùng two pointers dạng tổng cặp.",
     "Trong sliding window, khi thu hẹp cửa sổ quên cập nhật lại tổng/đếm của phần tử bị loại.",
     "Dùng hai vòng lặp lồng nhau thay vì two pointers: O(n^2) thay vì O(n)."],
    [{"q": "Two pointers đếm cặp tổng K yêu cầu mảng như thế nào?", "options": ["Không yêu cầu", "Đã sắp xếp", "Toàn số dương", "Không có số trùng"], "answer": 1, "explain": "Thuật toán dựa vào thứ tự để quyết định tăng l hay giảm r, nên mảng phải sắp xếp."},
     {"q": "Độ phức tạp của two pointers / sliding window thường là?", "options": ["O(n^2)", "O(n)", "O(n log n)", "O(1)"], "answer": 1, "explain": "Mỗi con trỏ chỉ di chuyển một chiều qua mảng một lần nên tổng là O(n)."},
     {"q": "Trong sliding window, khi cửa sổ vi phạm điều kiện thì làm gì?", "options": ["Mở rộng bên phải tiếp", "Thu hẹp bên trái cho tới khi thỏa lại", "Bắt đầu lại từ đầu", "Dừng thuật toán"], "answer": 1, "explain": "Dời con trỏ trái để loại phần tử, cập nhật lại trạng thái cửa sổ cho tới khi thỏa điều kiện."},
     {"q": "Cặp (2,5) và (5,2) trong bài đếm cặp tổng 7 được tính là?", "options": ["2 cặp", "1 cặp", "0 cặp", "Tùy thứ tự mảng"], "answer": 1, "explain": "Two pointers với l < r mỗi cặp không thứ tự chỉ được đếm một lần."}],
    "Hai con trỏ chỉ đi một chiều: O(n). Nhớ sắp xếp trước với dạng tổng cặp."))

LESSONS.append(L(19, "IV", "Thuật toán Tham lam (Greedy)",
    ["Tham lam nghĩa là: tại mỗi bước, chọn ngay phương án tốt nhất trước mắt, không nhìn lại, không hối hận.",
     "Ví dụ đổi tiền: cần trả 87 nghìn, có tờ 50, 20, 10, 5, 1. Lấy tờ lớn nhất có thể trước: 50, rồi 20, rồi 10, rồi 5, rồi 1, 1. Tổng 6 tờ, ít nhất có thể.",
     "Nhưng tham lam không phải lúc nào cũng đúng! Với mệnh giá 1, 3, 4 mà cần đổi 6: tham lam lấy 4 + 1 + 1 = 3 tờ, trong khi 3 + 3 = 2 tờ mới tối ưu.",
     "Vì vậy trước khi tham lam, phải chứng minh được: lựa chọn tốt nhất hiện tại luôn nằm trong một đáp án tối ưu. Nếu không chứng minh được, đừng tham lam.",
     "Các bài tham lam kinh điển: xếp lịch hoạt động (chọn hoạt động kết thúc sớm nhất), phủ đoạn, đổi tiền với mệnh giá chuẩn."],
    "Greedy: tại mỗi bước chọn lựa chọn cục bộ tốt nhất theo một tiêu chí, không quay lui. Đúng khi bài toán có tính chất lựa chọn tham lam (greedy choice property) và cấu trúc con tối ưu. Ví dụ đổi tiền với hệ mệnh giá chuẩn: lặp lấy mệnh giá lớn nhất <= số tiền còn lại. Xếp lịch: sắp xếp theo thời gian kết thúc tăng dần, chọn hoạt động nào bắt đầu sau khi hoạt động trước kết thúc.",
    "Bài toán: đổi 87 nghìn bằng các tờ 50, 20, 10, 5, 1. Đếm số tờ ít nhất.",
    ["Còn 87: lấy 50 -> còn 37, đếm 1 tờ", "Còn 37: lấy 20 -> còn 17, đếm 2 tờ",
     "Còn 17: lấy 10 -> còn 7, đếm 3 tờ", "Còn 7: lấy 5 -> còn 2, đếm 4 tờ",
     "Còn 2: lấy 1 -> còn 1, đếm 5 tờ", "Còn 1: lấy 1 -> còn 0, đếm 6 tờ", "Tổng 6 tờ"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<int> menhGia = {50, 20, 10, 5, 1};\n    int dem = 0;\n    for (int d : menhGia) {\n        dem += n / d;\n        n %= d;\n    }\n    cout << dem << '\\n';\n    return 0;\n}\n",
    "87",
    ["Áp dụng tham lam khi chưa chứng minh tính đúng đắn: có mệnh giá lạ thì tham lam sai.",
     "Xếp lịch hoạt động theo thời gian bắt đầu thay vì thời gian kết thúc: không tối ưu.",
     "Quên sắp xếp trước khi tham lam: thứ tự lựa chọn là linh hồn của greedy."],
    [{"q": "Tham lam đổi tiền 6 với mệnh giá 1, 3, 4 cho kết quả nào?", "options": ["2 tờ (3+3) tối ưu", "3 tờ (4+1+1)", "4 tờ", "Không đổi được"], "answer": 1, "explain": "Tham lam lấy 4 trước rồi 1+1, tổng 3 tờ, trong khi 3+3 chỉ cần 2 tờ — tham lam sai với mệnh giá này."},
     {"q": "Xếp lịch tối đa số hoạt động thì sắp xếp theo tiêu chí nào?", "options": ["Thời gian bắt đầu sớm nhất", "Thời gian kết thúc sớm nhất", "Thời lượng ngắn nhất", "Tên hoạt động"], "answer": 1, "explain": "Chọn hoạt động kết thúc sớm nhất để lại nhiều thời gian nhất cho các hoạt động sau."},
     {"q": "Trước khi dùng tham lam, điều quan trọng nhất là gì?", "options": ["Viết code nhanh", "Chứng minh lựa chọn cục bộ tốt nhất nằm trong đáp án tối ưu", "Dùng đệ quy", "Sắp xếp giảm dần"], "answer": 1, "explain": "Greedy chỉ đúng khi có tính chất lựa chọn tham lam; không chứng minh được thì có thể sai."},
     {"q": "Đổi 87 nghìn với mệnh giá 50, 20, 10, 5, 1 cần ít nhất bao nhiêu tờ?", "options": ["5", "6", "7", "8"], "answer": 1, "explain": "50+20+10+5+1+1 = 87, tổng 6 tờ."}],
    "Tham lam: chọn tốt nhất trước mắt, nhưng phải chứng minh được nó đúng. Xếp lịch: kết thúc sớm nhất."))

LESSONS.append(L(20, "IV", "Đệ quy và Quay lui (Backtracking)",
    ["Đệ quy là hàm gọi chính nó để giải bài toán nhỏ hơn, giống như búp bê Nga: mở con lớn ra thấy con nhỏ, mở mãi tới con nhỏ nhất thì dừng.",
     "Quay lui là đệ quy có thử và sai: thử một lựa chọn, đi tiếp; nếu bế tắc thì quay lại, thử lựa chọn khác. Giống như đi mê cung: gặp ngõ cụt thì quay lại ngã ba.",
     "Ví dụ liệt kê hoán vị của 1, 2, 3: chọn số đầu tiên (3 cách), rồi chọn số thứ hai trong các số còn lại, cứ thế tới hết.",
     "Mẹo quay lui: dùng mảng đánh dấu đã dùng số nào, thử xong thì bỏ đánh dấu (khôi phục trạng thái) rồi thử số khác.",
     "Nhớ: đệ quy luôn cần điều kiện dừng, và quay lui luôn cần khôi phục trạng thái sau khi thử."],
    "Đệ quy: hàm f(n) gọi f(n-1) với bài toán nhỏ hơn, có trường hợp cơ sở dừng lại. Backtracking: thử từng lựa chọn, đệ quy đi tiếp, sau đó hoàn tác (undo) lựa chọn để thử lựa chọn khác. Liệt kê hoán vị: dùng mảng used[] đánh dấu, xây dãy ans[] từng vị trí; khi đủ n số thì in ra. Độ phức tạp liệt kê hoán vị là O(n!).",
    "Bài toán: liệt kê mọi hoán vị của 1..3.",
    ["Chọn vị trí 1: thử 1 -> dãy [1]", "Chọn vị trí 2: thử 2 -> dãy [1,2]",
     "Chọn vị trí 3: thử 3 -> dãy [1,2,3]: in ra", "Quay lui: bỏ 3, thử hết; bỏ 2, thử 3 -> [1,3,2]: in ra",
     "Quay lui về vị trí 1: thử 2 -> [2,1,3], [2,3,1]; thử 3 -> [3,1,2], [3,2,1]", "Tổng 6 hoán vị"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint n;\nvector<int> a;\nvector<int> used;\nvoid backtrack() {\n    if ((int)a.size() == n) {\n        for (int x : a) cout << x << ' ';\n        cout << '\\n';\n        return;\n    }\n    for (int i = 1; i <= n; i++) {\n        if (!used[i]) {\n            used[i] = 1;\n            a.push_back(i);\n            backtrack();\n            a.pop_back();\n            used[i] = 0;\n        }\n    }\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    if (!(cin >> n)) return 0;\n    used.assign(n + 1, 0);\n    backtrack();\n    return 0;\n}\n",
    "3",
    ["Quên hoàn tác (bỏ đánh dấu) sau khi thử: các nhánh sau không còn lựa chọn nào.",
     "Đệ quy không có điều kiện dừng: tràn ngăn xếp.",
     "Liệt kê hoán vị với n = 12: 12! quá lớn, chương trình chạy không xong."],
    [{"q": "Trong quay lui, sau khi thử một lựa chọn và đệ quy xong thì phải làm gì?", "options": ["Giữ nguyên trạng thái", "Hoàn tác lựa chọn để thử lựa chọn khác", "Dừng chương trình", "In kết quả rồi thoát"], "answer": 1, "explain": "Phải khôi phục trạng thái (bỏ đánh dấu) thì các nhánh khác mới thử được lựa chọn đó."},
     {"q": "Số hoán vị của 1..4 là bao nhiêu?", "options": ["12", "16", "24", "8"], "answer": 2, "explain": "4! = 4·3·2·1 = 24 hoán vị."},
     {"q": "Đệ quy bắt buộc phải có gì?", "options": ["Vòng lặp for", "Điều kiện dừng (trường hợp cơ sở)", "Biến toàn cục", "Mảng đánh dấu"], "answer": 1, "explain": "Không có trường hợp cơ sở, hàm gọi chính nó mãi tới khi tràn ngăn xếp."},
     {"q": "Quay lui khác đệ quy thường ở điểm nào?", "options": ["Không khác", "Thử từng lựa chọn và hoàn tác khi quay lại", "Nhanh hơn", "Không dùng hàm"], "answer": 1, "explain": "Backtracking là đệ quy thử-sai: thử một lựa chọn, nếu không được thì quay lại thử lựa chọn khác."}],
    "Quay lui = thử + đệ quy + hoàn tác. Không hoàn tác thì các nhánh sau mất lựa chọn."))

LESSONS.append(L(21, "IV", "Mảng đánh dấu và map — đếm tần suất",
    ["Bài này là anh em của bài Map: khi giá trị bị giới hạn trong một khoảng nhỏ, mảng đánh dấu còn nhanh hơn cả map.",
     "Ví dụ điểm thi chỉ từ 0 tới 10: muốn đếm mỗi điểm có bao nhiêu bạn, chỉ cần mảng cnt[11], gặp điểm x thì cnt[x]++.",
     "Mảng đánh dấu là O(1) mỗi lần đếm, không tốn chi phí băm hay cây cân bằng như map. Nhưng nó chỉ dùng được khi miền giá trị nhỏ và biết trước.",
     "Khi giá trị lớn hoặc không biết trước (tới 10^9), hãy dùng map như bài 15. Hai công cụ này bổ sung cho nhau.",
     "Mẹo: tìm số xuất hiện nhiều nhất (mode), tìm số còn thiếu, kiểm tra trùng lặp — đều là bài của mảng đánh dấu."],
    "Mảng đánh dấu: vector<int> cnt(MAXV + 1, 0); với mỗi x: cnt[x]++. Tìm mode: duyệt cnt tìm giá trị lớn nhất. Kiểm tra trùng: cnt[x] > 1. Tìm số thiếu trong 1..n: số nào cnt[i] == 0. Lưu ý: giá trị có thể âm thì cần dời chỉ số (offset), hoặc dùng map thay thế. Độ phức tạp O(n + MAXV).",
    "Bài toán: nhập n số (0..100), tìm số xuất hiện nhiều nhất và số lần xuất hiện.",
    ["n = 7, a = [1, 2, 2, 3, 3, 3, 2]", "cnt[1] = 1, cnt[2] = 3, cnt[3] = 3",
     "Duyệt cnt: mode đầu tiên đạt 3 là số 2", "Kết quả: số 2 xuất hiện 3 lần"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    const int MAXV = 100;\n    vector<int> cnt(MAXV + 1, 0);\n    for (int i = 0; i < n; i++) { int x; cin >> x; if (x >= 0 && x <= MAXV) cnt[x]++; }\n    int best = 0, bestCnt = 0;\n    for (int v = 0; v <= MAXV; v++) {\n        if (cnt[v] > bestCnt) { bestCnt = cnt[v]; best = v; }\n    }\n    cout << best << ' ' << bestCnt << '\\n';\n    return 0;\n}\n",
    "7\n1 2 2 3 3 3 2",
    ["Khai báo mảng đánh dấu theo giá trị lớn nhất mà không kiểm tra: giá trị 10^9 làm tràn bộ nhớ.",
     "Quên khởi tạo mảng đếm bằng 0: đếm từ giá trị rác.",
     "Giá trị âm dùng làm chỉ số mảng: lỗi. Cần dời chỉ số hoặc dùng map."],
    [{"q": "Khi nào mảng đánh dấu tốt hơn map để đếm tần suất?", "options": ["Khi giá trị lớn tới 10^9", "Khi giá trị nằm trong khoảng nhỏ, biết trước", "Khi cần thứ tự key", "Khi cần lưu chuỗi"], "answer": 1, "explain": "Miền giá trị nhỏ thì mảng đánh dấu O(1) đơn giản, không tốn chi phí băm/cây như map."},
     {"q": "Gặp giá trị x thì mảng đánh dấu làm gì?", "options": ["cnt[x] = x", "cnt[x]++", "cnt[x] = 1", "Xóa cnt[x]"], "answer": 1, "explain": "Mỗi lần gặp x thì tăng bộ đếm tại vị trí x lên 1."},
     {"q": "Tìm số còn thiếu trong 1..n bằng mảng đánh dấu như thế nào?", "options": ["Số có cnt[i] == 0", "Số có cnt[i] lớn nhất", "Số có cnt[i] == 1", "Không tìm được"], "answer": 0, "explain": "Đánh dấu các số xuất hiện, số nào không được đánh dấu (cnt = 0) chính là số thiếu."},
     {"q": "Giá trị có thể âm thì mảng đánh dấu gặp vấn đề gì?", "options": ["Không vấn đề", "Chỉ số âm không hợp lệ, cần dời chỉ số hoặc dùng map", "Đếm sai một đơn vị", "Chạy chậm hơn"], "answer": 1, "explain": "Chỉ số mảng không được âm; có thể cộng offset để dời về không âm, hoặc dùng map."}],
    "Miền giá trị nhỏ: mảng đánh dấu. Miền lớn/không biết trước: map (bài 15)."))

LESSONS.append(L(22, "IV", "Sắp xếp với comparator tùy chỉnh",
    ["sort mặc định xếp số tăng dần, nhưng đời không chỉ có số: xếp học sinh theo điểm, xếp công việc theo hạn, xếp phân số theo giá trị...",
     "Comparator là một hàm trả lời câu hỏi: a nên đứng trước b hay không? Viết đúng thì sort làm phần còn lại.",
     "Ví dụ xếp học sinh: điểm cao trước; điểm bằng nhau thì tên đứng trước theo bảng chữ cái. Viết: nếu a.diem != b.diem thì a.diem > b.diem, ngược lại a.ten < b.ten.",
     "Quy tắc vàng: comparator phải nhất quán — nếu a trước b và b trước c thì a phải trước c. Vi phạm là sort cho kết quả lạ.",
     "Với struct, có thể nạp chồng toán tử < để sort không cần comparator. Với lambda, viết gọn ngay tại chỗ gọi sort."],
    "sort(a.begin(), a.end(), cmp) với cmp(a, b) trả true khi a đứng trước b (strict weak ordering: phản xạ sai, bắc cầu). Sắp xếp nhiều tiêu chí: so tiêu chí chính trước, bằng nhau mới so tiêu chí phụ. sort với greater<int>() để giảm dần. stable_sort giữ nguyên thứ tự ban đầu của các phần tử bằng nhau. Độ phức tạp O(n log n).",
    "Bài toán: nhập n học sinh (tên, điểm), xếp theo điểm giảm dần, điểm bằng thì tên tăng dần.",
    ["An 8, Binh 9, Chi 7", "So Binh(9) với An(8): 9 > 8 -> Binh trước An",
     "So An(8) với Chi(7): 8 > 7 -> An trước Chi", "Kết quả: Binh 9, An 8, Chi 7"],
    "#include <bits/stdc++.h>\nusing namespace std;\nstruct HS { string ten; int diem; };\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<HS> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i].ten >> a[i].diem;\n    sort(a.begin(), a.end(), [](const HS& x, const HS& y) {\n        if (x.diem != y.diem) return x.diem > y.diem;\n        return x.ten < y.ten;\n    });\n    for (auto &h : a) cout << h.ten << ' ' << h.diem << '\\n';\n    return 0;\n}\n",
    "3\nAn 8\nBinh 9\nChi 7",
    ["Comparator trả true cả hai chiều (a<b và b<a cùng đúng): vi phạm thứ tự, sort cho kết quả sai.",
     "Dùng <= trong comparator thay vì <: phá tính chất strict weak ordering.",
     "Quên tiêu chí phụ khi điểm bằng nhau: thứ tự các bạn bằng điểm trở nên ngẫu nhiên."],
    [{"q": "Comparator cmp(a, b) nên trả về true khi nào?", "options": ["Khi a == b", "Khi a nên đứng trước b", "Khi a nên đứng sau b", "Luôn trả true"], "answer": 1, "explain": "cmp(a, b) = true nghĩa là a đứng trước b trong thứ tự sắp xếp."},
     {"q": "Điểm bằng nhau thì xếp theo tên tăng dần. Viết comparator như thế nào?", "options": ["Chỉ so điểm", "Điểm khác thì điểm cao trước, bằng thì tên nhỏ trước", "Chỉ so tên", "Điểm thấp trước"], "answer": 1, "explain": "So tiêu chí chính trước, bằng nhau mới xét tiêu chí phụ."},
     {"q": "stable_sort khác sort ở điểm nào?", "options": ["Nhanh hơn", "Giữ nguyên thứ tự ban đầu của các phần tử bằng nhau", "Chỉ xếp số nguyên", "Không cần comparator"], "answer": 1, "explain": "stable_sort bảo toàn thứ tự tương đối ban đầu của các phần tử bằng nhau."},
     {"q": "Muốn sắp xếp giảm dần nhanh nhất thì dùng gì?", "options": ["sort rồi reverse", "sort với greater<int>()", "Viết vòng lặp tay", "Dùng set"], "answer": 1, "explain": "sort(a.begin(), a.end(), greater<int>()) xếp giảm dần trực tiếp."}],
    "Comparator: true = a đứng trước b. So tiêu chí chính trước, phụ sau. Đừng bao giờ trả true cả hai chiều."))

LESSONS.append(L(23, "IV", "Xử lý xâu và số lớn",
    ["Bài này ghép hai kỹ năng: xử lý chuỗi (bài 7) và số lớn (bài 12) để giải những bài thi hay ra.",
     "Ví dụ nhân một số rất lớn (dạng chuỗi) với một số nhỏ: nhân từng chữ số từ phải sang trái, nhớ phần dư, giống hệt cách tính tay.",
     "Ví dụ khác: cộng hai số lớn, so sánh hai số lớn, kiểm tra số lớn có chia hết cho 3 không (tổng các chữ số chia hết cho 3).",
     "Mẹo chia hết: một số chia hết cho 3 khi tổng các chữ số chia hết cho 3; chia hết cho 9 tương tự; chia hết cho 2, 5 thì chỉ cần nhìn chữ số cuối.",
     "Nhớ: số lớn lưu bằng string, đừng bao giờ cố nhét vào long long."],
    "Nhân số lớn (string) với số nhỏ int: duyệt từ phải sang trái, t = digit * k + nhớ, viết t % 10, nhớ = t / 10. Cộng số lớn: xem bài 12. So sánh: dài hơn thì lớn hơn, bằng nhau thì so từng ký tự từ trái. Dấu hiệu chia hết: cho 3/9 dùng tổng chữ số; cho 2/5/10 dùng chữ số cuối; cho 4 dùng hai chữ số cuối; cho 11 dùng hiệu tổng chữ số ở vị trí chẵn/lẻ.",
    "Bài toán: nhân số rất lớn 123456789123456789 với 7.",
    ["a = 123456789123456789, k = 7", "Từ phải sang: 9*7=63 -> viết 3 nhớ 6",
     "8*7+6=62 -> viết 2 nhớ 6", "7*7+6=55 -> viết 5 nhớ 5", "... tiếp tục tới hết",
     "Kết quả: 864197523864197523"],
    "#include <bits/stdc++.h>\nusing namespace std;\nstring mulBigSmall(string a, long long k) {\n    if (k == 0) return \"0\";\n    string res;\n    long long nho = 0;\n    for (int i = (int)a.size() - 1; i >= 0; i--) {\n        long long t = (a[i] - '0') * k + nho;\n        res.push_back(char('0' + t % 10));\n        nho = t / 10;\n    }\n    while (nho > 0) { res.push_back(char('0' + nho % 10)); nho /= 10; }\n    reverse(res.begin(), res.end());\n    return res;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    string a;\n    long long k;\n    if (!(cin >> a >> k)) return 0;\n    cout << mulBigSmall(a, k) << '\\n';\n    return 0;\n}\n",
    "123456789123456789 7",
    ["Nhân xong quên đảo ngược kết quả.",
     "Quên xử lý số nhớ còn lại sau vòng lặp.",
     "Dùng long long để lưu số lớn: tràn ngay với số dài hơn 18 chữ số."],
    [{"q": "Nhân số lớn (string) với số nhỏ thì nhân theo thứ tự nào?", "options": ["Từ trái sang phải", "Từ phải sang trái, nhớ phần dư", "Nhân chữ số đầu với chữ số cuối", "Không có thứ tự"], "answer": 1, "explain": "Như tính tay: nhân từ hàng đơn vị (bên phải) sang trái, mang số nhớ theo."},
     {"q": "Số lớn chia hết cho 3 khi nào?", "options": ["Chữ số cuối chia hết cho 3", "Tổng các chữ số chia hết cho 3", "Số chữ số chia hết cho 3", "Chữ số đầu chia hết cho 3"], "answer": 1, "explain": "Dấu hiệu chia hết cho 3: tổng các chữ số chia hết cho 3."},
     {"q": "So sánh hai số lớn dạng chuỗi (không có số 0 thừa ở đầu) thì làm sao?", "options": ["So từng ký tự từ trái", "Dài hơn thì lớn hơn; dài bằng thì so từng ký tự từ trái", "Ngắn hơn thì lớn hơn", "Đổi sang long long rồi so"], "answer": 1, "explain": "Số có nhiều chữ số hơn thì lớn hơn; bằng nhau về độ dài mới so từng chữ số từ trái sang."},
     {"q": "123456789123456789 * 7 bằng bao nhiêu?", "options": ["864197523864197523", "864197523864197522", "864197523864197524", "Không tính được"], "answer": 0, "explain": "Nhân từng chữ số với 7 từ phải sang trái, mang nhớ: kết quả 864197523864197523."}],
    "Số lớn: string + tính tay từ phải sang. Chia hết cho 3/9: tổng chữ số."))

LESSONS.append(L(24, "IV", "DP cơ bản: Knapsack",
    ren_narration("bai6", 6) + [
     "Hôm nay ta dùng tư duy đếm đó vào bài toán cái ba lô: chọn đồ sao cho giá trị lớn nhất mà không vượt sức chứa.",
     "Mỗi món đồ chỉ được chọn hoặc không chọn. Thử hết thì 2^n cách, quá nhiều. Quy hoạch động sẽ ghi nhớ kết quả của các bài toán nhỏ."],
    "Quy hoạch động (DP): chia bài toán thành các bài toán con, lưu kết quả để dùng lại, tránh tính trùng. Knapsack 0/1: dp[i][w] = giá trị lớn nhất dùng i món đầu với sức chứa w. Công thức: dp[i][w] = max(dp[i-1][w], dp[i-1][w-wi] + vi) nếu wi <= w. Tối ưu bộ nhớ: mảng 1 chiều duyệt w giảm dần. Độ phức tạp O(n·W).",
    "Bài toán: 3 món (nặng 2 giá trị 3), (3, 4), (4, 5); ba lô chứa tối đa 5.",
    ["Xét món 1 (2,3): dp[5] = 3", "Xét món 2 (3,4): dp[5] = max(3, dp[2]+4) = max(3, 7) = 7 (lấy món 1+2)",
     "Xét món 3 (4,5): dp[5] = max(7, dp[1]+5) = 7", "Kết quả tối ưu: 7 (lấy món 1 và món 2)"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n, W;\n    if (!(cin >> n >> W)) return 0;\n    vector<int> w(n), v(n);\n    for (int i = 0; i < n; i++) cin >> w[i] >> v[i];\n    vector<int> dp(W + 1, 0);\n    for (int i = 0; i < n; i++) {\n        for (int cap = W; cap >= w[i]; cap--) {\n            dp[cap] = max(dp[cap], dp[cap - w[i]] + v[i]);\n        }\n    }\n    cout << dp[W] << '\\n';\n    return 0;\n}\n",
    "3 5\n2 3\n3 4\n4 5",
    ["Duyệt sức chứa tăng dần trong knapsack 0/1: một món bị dùng nhiều lần thành knapsack không giới hạn.",
     "Khởi tạo dp sai: bài 0/1 khởi tạo 0, nhưng bài yêu cầu chứa đúng W thì khởi tạo -vô cùng trừ dp[0] = 0.",
     "Dùng đệ quy không ghi nhớ: tính trùng lặp theo cấp số nhân."],
    ren_quiz("6", 6),
    "Knapsack 0/1: dp một chiều, duyệt sức chứa GIẢM dần. Tăng dần là dùng món nhiều lần."))

LESSONS.append(L(25, "IV", "DP cơ bản: LIS",
    ["Dãy con tăng dài nhất — LIS — là bài DP kinh điển thứ hai, sau ba lô.",
     "Ví dụ dãy điểm thi của bạn qua các kỳ: 10, 9, 2, 5, 3, 7. Dãy tăng dài nhất là 2, 3, 7 (hoặc 2, 5, 7), dài 3.",
     "Định nghĩa dp[i] = độ dài LIS kết thúc tại vị trí i. Với mỗi i, nhìn lại mọi j < i: nếu a[j] < a[i] thì dp[i] = max(dp[i], dp[j] + 1).",
     "Cách này O(n^2). Với n tới 10^5, có cách O(n log n): duy trì mảng d, với mỗi x, tìm vị trí thay thế bằng lower_bound.",
     "LIS xuất hiện trong nhiều bài biến thể: dãy con tăng dài nhất, xếp hộp lồng nhau, bài toán cầu..."],
    "LIS O(n^2): dp[i] = 1 + max{dp[j] : j < i, a[j] < a[i]}, đáp án = max dp[i]. LIS O(n log n): duy trì vector d (d[k] = phần tử kết thúc nhỏ nhất của dãy tăng dài k+1); với mỗi x: pos = lower_bound(d, x); nếu pos == cuối thì push_back, không thì d[pos] = x; đáp án = d.size(). Chú ý: lower_bound cho dãy tăng nghiêm ngặt; dùng upper_bound nếu cho phép bằng nhau.",
    "Bài toán: dãy [10, 9, 2, 5, 3, 7]. Tìm độ dài LIS.",
    ["dp[0]=1 (10)", "dp[1]=1 (9, không có j < 1 mà a[j] < 9... 10 > 9 nên không nối được)",
     "dp[2]=1 (2)", "dp[3]=2 (5 nối sau 2)", "dp[4]=2 (3 nối sau 2)", "dp[5]=3 (7 nối sau 3 hoặc 5)",
     "Đáp án: 3 (dãy 2, 3, 7)"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<int> a(n);\n    for (int i = 0; i < n; i++) cin >> a[i];\n    vector<int> d;\n    for (int x : a) {\n        auto it = lower_bound(d.begin(), d.end(), x);\n        if (it == d.end()) d.push_back(x);\n        else *it = x;\n    }\n    cout << d.size() << '\\n';\n    return 0;\n}\n",
    "6\n10 9 2 5 3 7",
    ["Dùng lower_bound khi đề cho dãy không giảm (cho phép bằng nhau): phải dùng upper_bound.",
     "Nhầm LIS với dãy con liên tục tăng: LIS không cần liên tục, chỉ cần giữ thứ tự.",
     "Dùng O(n^2) khi n = 10^5: quá chậm, cần O(n log n)."],
    [{"q": "Độ dài LIS của dãy [10, 9, 2, 5, 3, 7] là?", "options": ["2", "3", "4", "6"], "answer": 1, "explain": "Dãy tăng dài nhất là 2, 3, 7 (hoặc 2, 5, 7), dài 3."},
     {"q": "Công thức dp[i] của LIS O(n^2) là gì?", "options": ["dp[i] = dp[i-1] + 1", "dp[i] = 1 + max dp[j] với j < i và a[j] < a[i]", "dp[i] = max a[j]", "dp[i] = i + 1"], "answer": 1, "explain": "LIS kết thúc tại i nối thêm a[i] vào LIS tốt nhất trong các vị trí trước có giá trị nhỏ hơn."},
     {"q": "Cách O(n log n) cho LIS dùng hàm nào?", "options": ["upper_bound luôn", "lower_bound để tìm vị trí thay thế", "sort toàn bộ", "binary search trên mảng gốc"], "answer": 1, "explain": "Với mỗi x, lower_bound tìm vị trí đầu tiên >= x trong mảng d để thay thế, giữ d luôn tăng."},
     {"q": "LIS có yêu cầu các phần tử liên tục trong mảng gốc không?", "options": ["Có, phải liên tục", "Không, chỉ cần giữ thứ tự", "Có, trừ phần tử đầu", "Tùy bài"], "answer": 1, "explain": "Dãy con (subsequence) chỉ cần giữ thứ tự, không cần liên tục; liên tục là dãy con liên tiếp (subarray)."}],
    "LIS O(n log n): mảng d + lower_bound. Tăng nghiêm ngặt: lower_bound; không giảm: upper_bound."))

LESSONS.append(L(26, "IV", "DP trên lưới",
    ["Tưởng tượng bạn đứng ở góc trên-trái của một bàn cờ, mỗi bước chỉ được đi xuống hoặc sang phải. Có bao nhiêu đường tới góc dưới-phải?",
     "Đây là DP trên lưới: dp[i][j] = số đường tới ô (i,j) = dp[i-1][j] + dp[i][j-1] (đi từ trên xuống hoặc từ trái sang).",
     "Nếu có chướng ngại vật ở một ô, dp tại ô đó bằng 0, không đi qua được.",
     "Bài toán này còn mở rộng: đường đi có tổng lớn nhất/nhỏ nhất, đường đi qua các ô có chi phí, robot thu thập vật phẩm...",
     "Quy tắc DP trên lưới: điền theo thứ tự hàng, cột tăng dần, vì dp[i][j] chỉ phụ thuộc ô trên và ô trái đã tính rồi."],
    "dp[i][j] = số cách tới ô (i,j). Khởi tạo dp[0][0] = 1 (nếu ô bắt đầu không bị chặn). Với ô bị chặn: dp = 0. Công thức: dp[i][j] = dp[i-1][j] + dp[i][j-1]. Điền theo hàng tăng dần, cột tăng dần. Dùng long long vì số đường tăng rất nhanh. Bài toán tổng lớn nhất tương tự: dp[i][j] = a[i][j] + max(dp[i-1][j], dp[i][j-1]).",
    "Bài toán: lưới 3x3, ô (1,1) (0-based) bị chặn. Đếm số đường từ (0,0) tới (2,2), chỉ đi xuống/phải.",
    ["dp[0] = [1, 1, 1]", "Hàng 1: dp[1][0] = 1, dp[1][1] = 0 (chặn), dp[1][2] = 1 + 0 = 1",
     "Hàng 2: dp[2][0] = 1, dp[2][1] = 1 + 0 = 1, dp[2][2] = 1 + 1 = 2", "Kết quả: 2 đường"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int m, n;\n    if (!(cin >> m >> n)) return 0;\n    vector<vector<int>> a(m, vector<int>(n));\n    for (int i = 0; i < m; i++)\n        for (int j = 0; j < n; j++) cin >> a[i][j];\n    vector<vector<long long>> dp(m, vector<long long>(n, 0));\n    if (a[0][0] == 0) dp[0][0] = 1;\n    for (int i = 0; i < m; i++) {\n        for (int j = 0; j < n; j++) {\n            if (a[i][j] == 1) { dp[i][j] = 0; continue; }\n            if (i > 0) dp[i][j] += dp[i - 1][j];\n            if (j > 0) dp[i][j] += dp[i][j - 1];\n        }\n    }\n    cout << dp[m - 1][n - 1] << '\\n';\n    return 0;\n}\n",
    "3 3\n0 0 0\n0 1 0\n0 0 0",
    ["Quên đặt dp của ô bị chặn bằng 0: đường đi xuyên qua tường.",
     "Điền dp không theo thứ tự: dp[i][j] dùng ô chưa tính.",
     "Dùng int cho số đường: số đường tăng theo cấp số nhân, tràn int rất nhanh."],
    [{"q": "dp[i][j] đếm số đường tới ô (i,j) (chỉ đi xuống/phải) bằng gì?", "options": ["dp[i-1][j] + dp[i][j-1]", "dp[i-1][j] * dp[i][j-1]", "dp[i-1][j-1]", "dp[i][j-1] - dp[i-1][j]"], "answer": 0, "explain": "Muốn tới (i,j) thì bước cuối từ ô trên hoặc ô trái tới, cộng số đường của hai ô đó."},
     {"q": "Ô bị chặn trong DP lưới thì dp bằng bao nhiêu?", "options": ["1", "0", "-1", "Không xác định"], "answer": 1, "explain": "Ô bị chặn không đi qua được nên có 0 đường tới đó."},
     {"q": "Thứ tự điền dp trên lưới là?", "options": ["Tùy ý", "Hàng tăng dần, cột tăng dần", "Từ dưới lên trên", "Đường chéo ngẫu nhiên"], "answer": 1, "explain": "dp[i][j] phụ thuộc ô trên và ô trái nên phải điền theo hàng, cột tăng dần."},
     {"q": "Lưới 3x3 không có chướng ngại vật có bao nhiêu đường từ góc này sang góc kia?", "options": ["4", "6", "9", "20"], "answer": 1, "explain": "Cần 2 bước xuống + 2 bước phải, chọn vị trí 2 bước xuống trong 4 bước: C(4,2) = 6."}],
    "DP lưới: dp[i][j] = trên + trái. Ô chặn = 0. Điền theo hàng, cột tăng dần."))

LESSONS.append(L(27, "IV", "BFS/DFS trên lưới (loang, đếm đảo, đường đi ngắn nhất)",
    ["Bạn đã bao giờ đổ nước lên bàn cờ chưa? Nước loang ra bốn phía, ô nào kề ô ướt thì cũng ướt. Đó chính là BFS/DFS trên lưới.",
     "Đếm đảo: một hòn đảo là một vùng đất liền kề nhau. Mỗi lần gặp đất chưa thăm, ta loang hết cả đảo rồi tăng biến đếm lên một.",
     "DFS loang bằng đệ quy: đi sâu tới khi hết đường mới quay lại. BFS loang bằng hàng đợi: lan từng lớp như sóng nước.",
     "Tìm đường ngắn nhất trên lưới không trọng số: BFS cho ra đường ngắn nhất, vì BFS thăm các ô theo từng lớp khoảng cách tăng dần.",
     "Bốn hướng: lên, xuống, trái, phải. Dùng mảng dx, dy và mảng visited để không thăm lại ô cũ."],
    "DFS đệ quy: thăm ô (x,y), đánh dấu, đệ quy sang 4 ô kề là đất và chưa thăm. BFS: dùng queue, bắt đầu từ ô nguồn, mỗi bước mở rộng 4 hướng, lưu khoảng cách dist. Đếm đảo: duyệt mọi ô, gặp đất chưa thăm thì BFS/DFS loang và đếm++. Đường ngắn nhất không trọng số: BFS, dist[kề] = dist[hiện tại] + 1. Luôn kiểm tra biên và visited trước khi thăm.",
    "Bài toán: lưới 4x5, đếm số đảo (1 là đất, 0 là nước).",
    ["11000", "11000", "00100", "00011",
     "Ô (0,0) là đất chưa thăm: loang được đảo 1 gồm (0,0),(0,1),(1,0),(1,1)",
     "Ô (2,2) là đất chưa thăm: loang được đảo 2 chỉ có một ô",
     "Ô (3,3) là đất chưa thăm: loang được đảo 3 gồm (3,3),(3,4)", "Tổng 3 đảo"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint m, n;\nvector<string> a;\nvector<vector<int>> vis;\nint dx[4] = {-1, 1, 0, 0};\nint dy[4] = {0, 0, -1, 1};\nvoid dfs(int x, int y) {\n    vis[x][y] = 1;\n    for (int d = 0; d < 4; d++) {\n        int nx = x + dx[d], ny = y + dy[d];\n        if (nx < 0 || nx >= m || ny < 0 || ny >= n) continue;\n        if (a[nx][ny] == '1' && !vis[nx][ny]) dfs(nx, ny);\n    }\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    if (!(cin >> m >> n)) return 0;\n    a.resize(m);\n    for (int i = 0; i < m; i++) cin >> a[i];\n    vis.assign(m, vector<int>(n, 0));\n    int dem = 0;\n    for (int i = 0; i < m; i++)\n        for (int j = 0; j < n; j++)\n            if (a[i][j] == '1' && !vis[i][j]) { dfs(i, j); dem++; }\n    cout << dem << '\\n';\n    return 0;\n}\n",
    "4 5\n11000\n11000\n00100\n00011",
    ["Quên mảng visited: loang qua lại giữa hai ô kề nhau gây đệ quy vô hạn.",
     "Quên kiểm tra biên: truy cập ngoài lưới gây lỗi.",
     "DFS đệ quy trên lưới lớn (10^6 ô): tràn ngăn xếp, nên dùng BFS bằng hàng đợi."],
    [{"q": "Đếm đảo bằng DFS: mỗi lần gặp ô đất chưa thăm thì làm gì?", "options": ["Tăng biến đếm và loang hết cả đảo", "Chỉ tăng biến đếm", "Bỏ qua", "Đếm ô đó là một đảo riêng"], "answer": 0, "explain": "Một lần loang sẽ thăm hết mọi ô đất kề nhau của cùng một đảo, rồi mới tăng biến đếm."},
     {"q": "Tìm đường ngắn nhất trên lưới không trọng số thì dùng gì?", "options": ["DFS", "BFS", "Tham lam", "Sắp xếp"], "answer": 1, "explain": "BFS thăm các ô theo lớp khoảng cách tăng dần nên lần đầu tới đích là đường ngắn nhất."},
     {"q": "Mảng visited trong loang dùng để làm gì?", "options": ["Đếm số đảo", "Tránh thăm lại ô đã thăm", "Lưu khoảng cách", "Kiểm tra biên"], "answer": 1, "explain": "Không có visited, hai ô kề nhau sẽ loang qua lại mãi gây vòng lặp vô hạn."},
     {"q": "Loang 4 hướng dùng mảng nào?", "options": ["dx = {-1,1,0,0}, dy = {0,0,-1,1}", "dx = {-1,1}, dy = {-1,1}", "Chỉ cần một hướng", "dx = {1,1,1,1}"], "answer": 0, "explain": "Bốn cặp (dx, dy) tương ứng lên, xuống, trái, phải."}],
    "Đếm đảo: gặp đất chưa thăm -> loang hết -> đếm++. Đường ngắn nhất không trọng số: BFS."))

# ---------------------------------------------------------------- Part V
LESSONS.append(L(28, "V", "DP nâng cao (Fibonacci, bậc thang, Kadane, LCS, biến đổi xâu)",
    ["DP nâng cao là lúc ta ghép các mẫu DP cơ bản thành những bài toán lớn hơn.",
     "Fibonacci: f(n) = f(n-1) + f(n-2). Bậc thang: lên n bậc, mỗi bước 1 hoặc 2 bậc, số cách cũng là Fibonacci!",
     "Kadane: dãy con liên tục có tổng lớn nhất. Duy trì tổng tốt nhất kết thúc tại i: cur = max(a[i], cur + a[i]).",
     "LCS: dãy con chung dài nhất của hai chuỗi. dp[i][j]: nếu s[i]==t[j] thì dp[i-1][j-1]+1, ngược lại max(dp[i-1][j], dp[i][j-1]).",
     "Biến đổi xâu (edit distance): số phép chèn/xóa/thay ít nhất để biến xâu này thành xâu kia, công thức tương tự LCS."],
    "Fibonacci DP: f[0]=0, f[1]=1, f[i]=f[i-1]+f[i-2], O(n), chỉ cần hai biến. Bậc thang n bậc bước 1/2: ways[n]=ways[n-1]+ways[n-2]. Kadane: cur = max(a[i], cur+a[i]); ans = max(ans, cur); O(n). LCS: dp[i][j] với i, j là độ dài tiền tố; bằng nhau thì +1, khác thì max trên/trái; O(n·m). Edit distance: dp[i][j] = min(dp[i-1][j]+1, dp[i][j-1]+1, dp[i-1][j-1]+cost) với cost = 0 nếu ký tự giống, 1 nếu khác.",
    "Bài toán: tìm LCS của \"abcde\" và \"ace\".",
    ["dp với s=abcde, t=ace", "a == a: dp=1", "b != c: lấy max trên/trái",
     "c == c: dp = dp trước + 1 = 2", "d != e: giữ 2", "e == e: dp = 3", "LCS = \"ace\", dài 3"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    string s, t;\n    if (!(cin >> s >> t)) return 0;\n    int n = (int)s.size(), m = (int)t.size();\n    vector<vector<int>> dp(n + 1, vector<int>(m + 1, 0));\n    for (int i = 1; i <= n; i++) {\n        for (int j = 1; j <= m; j++) {\n            if (s[i - 1] == t[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;\n            else dp[i][j] = max(dp[i - 1][j], dp[i][j - 1]);\n        }\n    }\n    cout << dp[n][m] << '\\n';\n    return 0;\n}\n",
    "abcde\nace",
    ["Fibonacci đệ quy không ghi nhớ: độ phức tạp O(2^n), n = 40 đã chạy rất lâu.",
     "LCS nhầm chỉ số: dp[i][j] dùng s[i-1], t[j-1] (chuỗi 0-based, dp 1-based).",
     "Kadane khởi tạo ans = 0: sai khi mảng toàn số âm, đáp án phải là số âm lớn nhất."],
    [{"q": "Số cách lên n bậc thang, mỗi bước 1 hoặc 2 bậc, bằng gì?", "options": ["n!", "Fibonacci: ways[n] = ways[n-1] + ways[n-2]", "2^n", "n^2"], "answer": 1, "explain": "Bước cuối là 1 bậc (còn n-1 bậc) hoặc 2 bậc (còn n-2 bậc), nên số cách tuân theo Fibonacci."},
     {"q": "Kadane tìm dãy con liên tục có tổng lớn nhất dùng công thức nào?", "options": ["cur = cur + a[i]", "cur = max(a[i], cur + a[i])", "cur = min(a[i], cur + a[i])", "cur = a[i] * cur"], "answer": 1, "explain": "Hoặc bắt đầu dãy mới tại a[i], hoặc nối tiếp dãy cũ; lấy giá trị lớn hơn."},
     {"q": "LCS của \"abcde\" và \"ace\" dài bao nhiêu?", "options": ["2", "3", "4", "5"], "answer": 1, "explain": "Dãy con chung dài nhất là \"ace\", dài 3."},
     {"q": "Khi s[i] != t[j] trong LCS, dp[i][j] bằng gì?", "options": ["dp[i-1][j-1] + 1", "max(dp[i-1][j], dp[i][j-1])", "dp[i-1][j-1]", "0"], "answer": 1, "explain": "Bỏ một ký tự ở một trong hai chuỗi, lấy kết quả tốt hơn trong hai cách bỏ."}],
    "Bậc thang = Fibonacci. Kadane: cur = max(a[i], cur+a[i]). LCS: giống thì +1, khác thì max trên/trái."))

LESSONS.append(L(29, "V", "Đồ thị cơ bản (biểu diễn, DFS/BFS, thành phần liên thông)",
    ["Đồ thị là cách mô tả quan hệ: người là đỉnh, tình bạn là cạnh. Mạng xã hội, bản đồ đường, mạng máy tính — tất cả đều là đồ thị.",
     "Biểu diễn phổ biến nhất: danh sách kề — mỗi đỉnh lưu danh sách các đỉnh kề với nó. Nhẹ, nhanh, dùng cho hầu hết các bài thi.",
     "DFS đi sâu như người tò mò: cứ đi tiếp tới khi hết đường mới quay lại. BFS đi theo lớp như sóng lan: thăm hết hàng xóm rồi mới tới hàng xóm của hàng xóm.",
     "Thành phần liên thông: một nhóm đỉnh mà từ đỉnh nào cũng đi tới được đỉnh nào trong nhóm. Đếm bằng cách DFS/BFS từ mỗi đỉnh chưa thăm.",
     "Đồ thị vô hướng: cạnh hai chiều. Đồ thị có hướng: cạnh một chiều, đi được một hướng thôi."],
    "Danh sách kề: vector<vector<int>> adj(n+1); với mỗi cạnh (u,v) vô hướng: adj[u].push_back(v); adj[v].push_back(u). DFS đệ quy: thăm u, đánh dấu, đệ quy sang các v kề chưa thăm. BFS: queue, dist. Đếm thành phần liên thông: đếm số lần bắt đầu DFS/BFS từ đỉnh chưa thăm. Độ phức tạp O(n + m).",
    "Bài toán: đồ thị 5 đỉnh, cạnh 1-2, 2-3, 4-5. Đếm thành phần liên thông.",
    ["Đỉnh 1 chưa thăm: DFS loang được {1, 2, 3} -> thành phần 1",
     "Đỉnh 4 chưa thăm: DFS loang được {4, 5} -> thành phần 2",
     "Đỉnh 5 đã thăm. Tổng 2 thành phần liên thông"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint n, m;\nvector<vector<int>> adj;\nvector<int> vis;\nvoid dfs(int u) {\n    vis[u] = 1;\n    for (int v : adj[u]) if (!vis[v]) dfs(v);\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    if (!(cin >> n >> m)) return 0;\n    adj.assign(n + 1, {});\n    for (int i = 0; i < m; i++) {\n        int u, v;\n        cin >> u >> v;\n        adj[u].push_back(v);\n        adj[v].push_back(u);\n    }\n    vis.assign(n + 1, 0);\n    int dem = 0;\n    for (int u = 1; u <= n; u++) {\n        if (!vis[u]) { dfs(u); dem++; }\n    }\n    cout << dem << '\\n';\n    return 0;\n}\n",
    "5 3\n1 2\n2 3\n4 5",
    ["Đồ thị vô hướng mà chỉ thêm cạnh một chiều: mất liên thông.",
     "DFS đệ quy trên đồ thị sâu (10^5 đỉnh xếp thành đường thẳng): tràn ngăn xếp, dùng BFS hoặc DFS bằng stack.",
     "Quên đánh dấu visited khi thêm vào hàng đợi BFS: một đỉnh vào hàng đợi nhiều lần."],
    [{"q": "Biểu diễn đồ thị nào được dùng nhiều nhất trong thi đấu?", "options": ["Ma trận kề", "Danh sách kề", "Danh sách cạnh", "Ma trận trọng số"], "answer": 1, "explain": "Danh sách kề nhẹ và duyệt các đỉnh kề nhanh, phù hợp đồ thị thưa thường gặp trong đề thi."},
     {"q": "Đếm thành phần liên thông bằng cách nào?", "options": ["Đếm số đỉnh", "Đếm số lần bắt đầu DFS/BFS từ đỉnh chưa thăm", "Đếm số cạnh", "Sắp xếp các đỉnh"], "answer": 1, "explain": "Mỗi lần loang từ một đỉnh chưa thăm sẽ thăm hết đúng một thành phần liên thông."},
     {"q": "BFS khác DFS ở điểm nào?", "options": ["BFS thăm theo lớp khoảng cách, DFS đi sâu trước", "BFS nhanh hơn mọi trường hợp", "DFS không cần visited", "BFS chỉ dùng cho đồ thị có hướng"], "answer": 0, "explain": "BFS dùng hàng đợi nên thăm theo từng lớp; DFS dùng đệ quy/stack nên đi sâu hết một nhánh trước."},
     {"q": "Đồ thị 5 đỉnh, cạnh 1-2, 2-3, 4-5 có bao nhiêu thành phần liên thông?", "options": ["1", "2", "3", "5"], "answer": 1, "explain": "Hai nhóm {1,2,3} và {4,5} không nối với nhau nên có 2 thành phần."}],
    "Danh sách kề là mặc định. Đếm thành phần = đếm lần loang từ đỉnh chưa thăm."))

LESSONS.append(L(30, "V", "Dijkstra",
    ["Bản đồ đường đi: từ nhà tới trường có nhiều đường, mỗi đoạn đường mất một thời gian khác nhau. Đường nào nhanh nhất?",
     "Thuật toán Dijkstra trả lời câu hỏi đó: luôn mở rộng đỉnh gần nhất chưa xử lý, giống như sóng lan nhưng sóng chạy nhanh hơn trên đường ngắn.",
     "Cách làm: giữ dist[v] là khoảng cách ngắn nhất đã biết tới v. Dùng priority_queue lấy đỉnh có dist nhỏ nhất, nới lỏng các cạnh kề: nếu đi qua u mà tới v nhanh hơn thì cập nhật.",
     "Điều kiện quan trọng: mọi trọng số phải không âm. Có cạnh âm thì Dijkstra sai, phải dùng Bellman-Ford.",
     "Độ phức tạp O((n + m) log n) với hàng đợi ưu tiên. Mẹo: khi lấy đỉnh ra khỏi hàng đợi mà dist đã cũ (lớn hơn dist[v] đã lưu) thì bỏ qua."],
    "Khởi tạo dist[s] = 0, các đỉnh khác = vô cùng. priority_queue<pair<ll,int>, vector<...>, greater<...>> pq; push {0, s}. Trong khi pq không rỗng: lấy (d, u); nếu d != dist[u] thì bỏ qua (bản ghi cũ); với mỗi cạnh (u, v, w): nếu dist[v] > d + w thì cập nhật dist[v] = d + w và push {dist[v], v}. Trọng số phải >= 0. Đỉnh không tới được giữ dist = vô cùng.",
    "Bài toán: đồ thị 4 đỉnh, cạnh 1-2 (1), 1-3 (4), 2-3 (2), 3-4 (1). Khoảng cách ngắn nhất từ 1.",
    ["dist = [inf, 0, inf, inf, inf], lấy đỉnh 1 (d=0)", "Nới 1->2: dist[2] = 1; 1->3: dist[3] = 4",
     "Lấy đỉnh 2 (d=1): nới 2->3: dist[3] = min(4, 1+2) = 3",
     "Lấy đỉnh 3 (d=3): nới 3->4: dist[4] = 4", "Lấy đỉnh 4 (d=4): xong",
     "Kết quả: 0 1 3 4"],
    "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n, m;\n    if (!(cin >> n >> m)) return 0;\n    vector<vector<pair<int,int>>> adj(n + 1);\n    for (int i = 0; i < m; i++) {\n        int u, v, w;\n        cin >> u >> v >> w;\n        adj[u].push_back({v, w});\n        adj[v].push_back({u, w});\n    }\n    const long long INF = (long long)4e18;\n    vector<long long> dist(n + 1, INF);\n    dist[1] = 0;\n    using pli = pair<long long,int>;\n    priority_queue<pli, vector<pli>, greater<pli>> pq;\n    pq.push({0, 1});\n    while (!pq.empty()) {\n        auto [d, u] = pq.top(); pq.pop();\n        if (d != dist[u]) continue;\n        for (auto [v, w] : adj[u]) {\n            if (dist[v] > d + w) {\n                dist[v] = d + w;\n                pq.push({dist[v], v});\n            }\n        }\n    }\n    for (int i = 1; i <= n; i++) {\n        if (dist[i] == INF) cout << -1;\n        else cout << dist[i];\n        cout << (i == n ? '\\n' : ' ');\n    }\n    return 0;\n}\n",
    "4 4\n1 2 1\n1 3 4\n2 3 2\n3 4 1",
    ["Dùng Dijkstra với cạnh âm: kết quả sai, phải dùng Bellman-Ford.",
     "Quên bỏ qua bản ghi cũ trong hàng đợi: vẫn đúng nhưng chậm hơn.",
     "Dùng int cho khoảng cách: tổng đường đi có thể vượt 2·10^9, dùng long long."],
    [{"q": "Dijkstra yêu cầu trọng số cạnh như thế nào?", "options": ["Âm cũng được", "Không âm", "Dương nghiêm ngặt", "Bằng nhau hết"], "answer": 1, "explain": "Dijkstra dựa vào việc đỉnh lấy ra khỏi hàng đợi đã có khoảng cách tối ưu, điều này sai khi có cạnh âm."},
     {"q": "Khi lấy (d, u) ra khỏi hàng đợi mà d != dist[u] thì làm gì?", "options": ["Cập nhật lại dist[u] = d", "Bỏ qua vì đây là bản ghi cũ", "Dừng thuật toán", "Thêm u vào lại"], "answer": 1, "explain": "dist[u] đã được cập nhật tốt hơn sau đó, bản ghi cũ này không còn giá trị."},
     {"q": "Độ phức tạp của Dijkstra với hàng đợi ưu tiên là?", "options": ["O(n + m)", "O((n + m) log n)", "O(n^2)", "O(n log n) luôn"], "answer": 1, "explain": "Mỗi cạnh có thể gây một lần push O(log n), tổng O((n+m) log n)."},
     {"q": "Đỉnh không tới được từ nguồn thì dist bằng gì?", "options": ["0", "-1 (khi in ra)", "1", "Không xác định"], "answer": 1, "explain": "dist giữ nguyên vô cùng (INF); khi in ra ta quy ước in -1 cho đỉnh không tới được."}],
    "Trọng số không âm mới dùng Dijkstra. Bỏ qua bản ghi cũ trong hàng đợi. Khoảng cách dùng long long."))

LESSONS.append(L(31, "V", "Tổng hợp và luyện đề",
    ren_narration("bai7", 8),
    "Bài cuối cùng: ghép mọi mảnh đã học thành kỹ năng làm bài thi thật. Quy trình làm bài: đọc đề, gạch chân input/output/giới hạn; chọn cấu trúc dữ liệu và thuật toán theo giới hạn; viết code sạch; test với ví dụ, test biên, test lớn; nộp bài. Bài tổng hợp hôm nay: đếm số nguyên tố tới n, tính tổng của chúng và ƯCLN của n với tổng đó — một bài nhỏ nhưng dùng cả sàng, tổng tiền tố và Euclid. Chúc bạn thi tốt!",
    "Bài toán: nhập n. Đếm số nguyên tố <= n bằng sàng Eratosthenes, tính tổng của chúng, rồi tính ƯCLN(n, tổng).",
    ["n = 20", "Sàng tới 20: các số nguyên tố 2, 3, 5, 7, 11, 13, 17, 19",
     "Đếm: 8 số", "Tổng: 2+3+5+7+11+13+17+19 = 77",
     "gcd(20, 77): gcd(77, 20) -> gcd(20, 17) -> gcd(17, 3) -> gcd(3, 2) -> gcd(2, 1) -> gcd(1, 0) = 1",
     "Kết quả: 8 77 1"],
    "#include <bits/stdc++.h>\nusing namespace std;\nlong long gcd_ll(long long a, long long b) {\n    while (b != 0) { long long r = a % b; a = b; b = r; }\n    return a;\n}\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<bool> isPrime(n + 1, true);\n    if (n >= 0) isPrime[0] = false;\n    if (n >= 1) isPrime[1] = false;\n    for (int i = 2; 1LL * i * i <= n; i++) {\n        if (isPrime[i]) {\n            for (int j = i * i; j <= n; j += i) isPrime[j] = false;\n        }\n    }\n    long long dem = 0, tong = 0;\n    for (int i = 2; i <= n; i++) if (isPrime[i]) { dem++; tong += i; }\n    cout << dem << ' ' << tong << ' ' << gcd_ll(n, tong) << '\\n';\n    return 0;\n}\n",
    "20",
    ["Làm bài không đọc giới hạn: chọn thuật toán sai ngay từ đầu.",
     "Test chỉ với ví dụ mẫu: bỏ qua test biên (n = 0, n = 1, n lớn nhất).",
     "Nộp bài khi code còn cảnh báo biên dịch: cảnh báo thường là lỗi đang chờ."],
    ren_quiz("7", 6),
    "Quy trình thi: đọc đề -> chọn thuật toán theo giới hạn -> code -> test biên -> nộp."))

# ---------------------------------------------------------------- Practice
# P(lessonId, suffix, title, statement, inputFormat, outputFormat,
#   sampleInput, [hiddenInput1, hiddenInput2], referenceSolution)
def P(lesson, suf, title, st, inf, outf, sample, hidden, ref):
    return {"id": f"p{lesson}{suf}", "lessonId": lesson, "title": title,
            "statement": st, "inputFormat": inf, "outputFormat": outf,
            "sampleInput": sample, "hiddenInputs": hidden, "ref": ref}

PRACTICE = []
B = "#include <bits/stdc++.h>\nusing namespace std;\nint main(){ios::sync_with_stdio(false);cin.tie(nullptr);"
E = "return 0;}"

PRACTICE.append(P(1, "a", "Tổng ba số",
    "Cho ba số nguyên a, b, c. Tính tổng của chúng.",
    "Một dòng gồm ba số nguyên a, b, c (|a|,|b|,|c| <= 10^9).",
    "In ra tổng a + b + c.", "1 2 3", ["-5 10 3", "1000000000 1000000000 1000000000"],
    B + "long long a,b,c;if(!(cin>>a>>b>>c))return 0;cout<<a+b+c<<'\\n';" + E))
PRACTICE.append(P(1, "b", "Diện tích và chu vi hình chữ nhật",
    "Cho chiều dài a và chiều rộng b của hình chữ nhật. Tính diện tích và chu vi.",
    "Một dòng gồm hai số nguyên dương a, b (a, b <= 10^9).",
    "Dòng 1 in diện tích, dòng 2 in chu vi.", "4 3", ["1 1", "100000 200000"],
    B + "long long a,b;if(!(cin>>a>>b))return 0;cout<<a*b<<'\\n'<<2*(a+b)<<'\\n';" + E))
PRACTICE.append(P(2, "a", "Tổng n số",
    "Cho n và n số nguyên. Tính tổng của chúng.",
    "Dòng 1: n (1 <= n <= 10^5). Dòng 2: n số nguyên, mỗi số có |x| <= 10^9.",
    "In ra tổng.", "5\n1 2 3 4 5", ["3\n-1 -2 -3", "1\n1000000000"],
    B + "int n;if(!(cin>>n))return 0;long long s=0,x;for(int i=0;i<n;i++){cin>>x;s+=x;}cout<<s<<'\\n';" + E))
PRACTICE.append(P(2, "b", "Số lớn nhất",
    "Cho n và n số nguyên. Tìm số lớn nhất.",
    "Dòng 1: n (1 <= n <= 10^5). Dòng 2: n số nguyên.",
    "In ra số lớn nhất.", "5\n3 1 4 1 5", ["4\n-5 -1 -9 -3", "1\n-7"],
    B + "int n;if(!(cin>>n))return 0;long long mx=LLONG_MIN,x;for(int i=0;i<n;i++){cin>>x;mx=max(mx,x);}cout<<mx<<'\\n';" + E))
PRACTICE.append(P(3, "a", "Chẵn hay lẻ",
    "Cho số nguyên n. In ra EVEN nếu n chẵn, ODD nếu n lẻ.",
    "Một số nguyên n (|n| <= 10^18).", "In ra EVEN hoặc ODD.", "7", ["0", "-4"],
    B + "long long n;if(!(cin>>n))return 0;cout<<(n%2==0?\"EVEN\":\"ODD\")<<'\\n';" + E))
PRACTICE.append(P(3, "b", "Lớn nhất trong ba số",
    "Cho ba số nguyên a, b, c. Tìm số lớn nhất.",
    "Một dòng gồm ba số nguyên.", "In ra số lớn nhất.", "3 9 5", ["-1 -5 -3", "7 7 7"],
    B + "long long a,b,c;if(!(cin>>a>>b>>c))return 0;cout<<max({a,b,c})<<'\\n';" + E))
PRACTICE.append(P(4, "a", "Tổng 1 tới n",
    "Cho n. Tính tổng 1 + 2 + ... + n.",
    "Một số nguyên n (1 <= n <= 10^9).", "In ra tổng.", "10", ["1", "1000000000"],
    B + "long long n;if(!(cin>>n))return 0;cout<<n*(n+1)/2<<'\\n';" + E))
PRACTICE.append(P(4, "b", "Giai thừa",
    "Cho n. Tính n! (giai thừa).",
    "Một số nguyên n (0 <= n <= 20).", "In ra n!.", "5", ["0", "20"],
    B + "int n;if(!(cin>>n))return 0;long long f=1;for(int i=2;i<=n;i++)f*=i;cout<<f<<'\\n';" + E))
PRACTICE.append(P(5, "a", "Ước chung lớn nhất",
    "Cho hai số nguyên dương a, b. Tìm ƯCLN của chúng.",
    "Một dòng gồm a, b (1 <= a, b <= 10^18).", "In ra ƯCLN(a, b).", "12 18", ["17 5", "1000000000000000000 999999999999999999"],
    B + "long long a,b;if(!(cin>>a>>b))return 0;cout<<std::gcd(a,b)<<'\\n';" + E))
PRACTICE.append(P(5, "b", "Lũy thừa",
    "Cho a, b. Tính a^b (b không âm, kết quả vừa trong 64-bit).",
    "Một dòng gồm a, b (1 <= a <= 10^9, 0 <= b <= 30, a^b <= 9*10^18).",
    "In ra a^b.", "2 10", ["3 0", "5 5"],
    B + "long long a,b;if(!(cin>>a>>b))return 0;long long r=1;while(b--){r*=a;}cout<<r<<'\\n';" + E))
PRACTICE.append(P(6, "a", "Lớn nhất và nhỏ nhất",
    "Cho n và n số nguyên. In ra số lớn nhất và nhỏ nhất.",
    "Dòng 1: n. Dòng 2: n số nguyên.", "Dòng 1: số lớn nhất, dòng 2: số nhỏ nhất.",
    "5\n3 1 4 1 5", ["3\n-2 -8 -1", "1\n42"],
    B + "int n;if(!(cin>>n))return 0;long long mx=LLONG_MIN,mn=LLONG_MAX,x;for(int i=0;i<n;i++){cin>>x;mx=max(mx,x);mn=min(mn,x);}cout<<mx<<'\\n'<<mn<<'\\n';" + E))
PRACTICE.append(P(6, "b", "Đảo ngược mảng",
    "Cho n và n số nguyên. In ra mảng theo thứ tự ngược lại.",
    "Dòng 1: n (1 <= n <= 10^5). Dòng 2: n số nguyên.",
    "In ra n số theo thứ tự ngược lại, cách nhau bởi dấu cách.",
    "5\n1 2 3 4 5", ["3\n7 7 7", "1\n9"],
    B + "int n;if(!(cin>>n))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];for(int i=n-1;i>=0;i--){if(i<n-1)cout<<' ';cout<<a[i];}cout<<'\\n';" + E))
PRACTICE.append(P(7, "a", "Đếm nguyên âm",
    "Cho một dòng văn bản (chữ cái và khoảng trắng). Đếm số nguyên âm a, e, i, o, u (không phân biệt hoa thường).",
    "Một dòng văn bản, độ dài <= 1000.", "In ra số nguyên âm.", "Hello World", ["AEIOUaeiou", "xyz"],
    B + "string s;getline(cin,s);int d=0;for(char c:s){char l=tolower((unsigned char)c);if(l=='a'||l=='e'||l=='i'||l=='o'||l=='u')d++;}cout<<d<<'\\n';" + E))
PRACTICE.append(P(7, "b", "Đếm từ",
    "Cho một dòng văn bản. Đếm số từ (các từ cách nhau bởi một hoặc nhiều khoảng trắng).",
    "Một dòng văn bản, độ dài <= 1000.", "In ra số từ.", "Hello   World", ["  a b  c ", "hello"],
    B + "string s;getline(cin,s);int d=0;bool in=false;for(char c:s){if(c!=' '&&c!='\\t'){if(!in){d++;in=true;}}else in=false;}cout<<d<<'\\n';" + E))
PRACTICE.append(P(8, "a", "ƯCLN và BCNN",
    "Cho a, b. In ra ƯCLN và BCNN của chúng.",
    "Một dòng gồm a, b (1 <= a, b <= 10^9).", "Dòng 1: ƯCLN, dòng 2: BCNN.",
    "12 18", ["7 13", "1000000000 999999937"],
    B + "long long a,b;if(!(cin>>a>>b))return 0;long long g=std::gcd(a,b);cout<<g<<'\\n'<<a/g*b<<'\\n';" + E))
PRACTICE.append(P(8, "b", "Đếm ước",
    "Cho n. Đếm số lượng ước của n.",
    "Một số nguyên n (1 <= n <= 10^12).", "In ra số lượng ước.", "12", ["1", "1000000000000"],
    B + "long long n;if(!(cin>>n))return 0;long long d=0;for(long long i=1;i*i<=n;i++)if(n%i==0)d+=(i*i==n)?1:2;cout<<d<<'\\n';" + E))
PRACTICE.append(P(9, "a", "Kiểm tra số nguyên tố",
    "Cho n. In ra YES nếu n là số nguyên tố, NO nếu không.",
    "Một số nguyên n (1 <= n <= 10^12).", "In ra YES hoặc NO.", "17", ["1", "999999999989"],
    B + "long long n;if(!(cin>>n))return 0;bool p=n>=2;for(long long i=2;i*i<=n&&p;i++)if(n%i==0)p=false;cout<<(p?\"YES\":\"NO\")<<'\\n';" + E))
PRACTICE.append(P(9, "b", "Đếm số nguyên tố",
    "Cho n. Đếm số lượng số nguyên tố <= n.",
    "Một số nguyên n (1 <= n <= 10^6).", "In ra số lượng.", "10", ["1", "1000000"],
    B + "int n;if(!(cin>>n))return 0;vector<bool>pr(n+1,true);if(n>=0)pr[0]=false;if(n>=1)pr[1]=false;for(int i=2;1LL*i*i<=n;i++)if(pr[i])for(int j=i*i;j<=n;j+=i)pr[j]=false;int d=0;for(int i=2;i<=n;i++)if(pr[i])d++;cout<<d<<'\\n';" + E))
PRACTICE.append(P(10, "a", "Nhân đồng dư",
    "Cho a, b, m. Tính (a * b) % m.",
    "Một dòng gồm a, b, m (0 <= a, b <= 10^18, 1 <= m <= 10^9).",
    "In ra (a * b) % m.", "123456789 987654321 1000000007", ["1000000000000000000 1000000000000000000 1000000007", "0 5 7"],
    B + "long long a,b,m;if(!(cin>>a>>b>>m))return 0;cout<<(long long)((__int128)(a%m)*(b%m)%m)<<'\\n';" + E))
PRACTICE.append(P(10, "b", "Cộng trừ đồng dư",
    "Cho a, b, m. Tính (a + b) % m và (a - b) % m (kết quả chuẩn hóa về [0, m)).",
    "Một dòng gồm a, b, m (|a|,|b| <= 10^18, 1 <= m <= 10^9).",
    "Dòng 1: (a+b)%m, dòng 2: (a-b)%m.", "5 -3 7", ["-10 -20 6", "1000000000000000000 1 1000000007"],
    B + "long long a,b,m;if(!(cin>>a>>b>>m))return 0;long long am=((a%m)+m)%m,bm=((b%m)+m)%m;cout<<(am+bm)%m<<'\\n'<<(am-bm+m)%m<<'\\n';" + E))
PRACTICE.append(P(11, "a", "Lũy thừa modulo",
    "Cho a, b, m. Tính a^b mod m.",
    "Một dòng gồm a, b, m (0 <= a <= 10^9, 0 <= b <= 10^18, 1 <= m <= 10^9).",
    "In ra a^b mod m.", "2 10 1000", ["3 0 100", "123456789 987654321 1000000007"],
    B + "long long a,b,m;if(!(cin>>a>>b>>m))return 0;long long r=1%m;a%=m;while(b){if(b&1)r=(long long)((__int128)r*a%m);a=(long long)((__int128)a*a%m);b>>=1;}cout<<r<<'\\n';" + E))
PRACTICE.append(P(11, "b", "Lũy thừa cuối cùng",
    "Cho a, b. Tính chữ số tận cùng của a^b (b >= 1).",
    "Một dòng gồm a, b (0 <= a <= 10^9, 1 <= b <= 10^18).", "In ra chữ số tận cùng của a^b.",
    "2 10", ["7 2", "3 1000000000000000000"],
    B + "long long a,b;if(!(cin>>a>>b))return 0;long long r=1;a%=10;while(b){if(b&1)r=r*a%10;a=a*a%10;b>>=1;}cout<<r<<'\\n';" + E))
PRACTICE.append(P(12, "a", "Cộng số lớn",
    "Cho hai số nguyên không âm rất lớn (mỗi số tới 1000 chữ số). Tính tổng của chúng.",
    "Một dòng gồm hai số (dạng chuỗi số, không có số 0 thừa ở đầu trừ số 0).",
    "In ra tổng.", "999999999999999999999 1", ["0 0", "123456789123456789123456789 987654321987654321987654321"],
    B + "string a,b;if(!(cin>>a>>b))return 0;string r;int i=a.size()-1,j=b.size()-1,c=0;while(i>=0||j>=0||c){int s=c;if(i>=0)s+=a[i--]-'0';if(j>=0)s+=b[j--]-'0';r.push_back('0'+s%10);c=s/10;}reverse(r.begin(),r.end());cout<<r<<'\\n';" + E))
PRACTICE.append(P(12, "b", "So sánh số lớn",
    "Cho hai số nguyên không âm rất lớn (tới 1000 chữ số). So sánh chúng.",
    "Một dòng gồm hai số.", "In ra < nếu a < b, > nếu a > b, = nếu a = b.",
    "123 124", ["999 999", "100000000000000000000 99999999999999999999"],
    B + "string a,b;if(!(cin>>a>>b))return 0;string r=\"=\";if(a.size()!=b.size())r=a.size()>b.size()?\">\":\"<\";else if(a!=b)r=a>b?\">\":\"<\";cout<<r<<'\\n';" + E))
PRACTICE.append(P(13, "a", "Đếm cặp",
    "Cho n. Đếm số cặp (i, j) với 1 <= i < j <= n.",
    "Một số nguyên n (1 <= n <= 10^9).", "In ra số cặp.", "5", ["1", "1000000000"],
    B + "long long n;if(!(cin>>n))return 0;cout<<n*(n-1)/2<<'\\n';" + E))
PRACTICE.append(P(13, "b", "Lũy thừa của 2",
    "Cho n. Tìm k nhỏ nhất sao cho 2^k >= n.",
    "Một số nguyên n (1 <= n <= 10^18).", "In ra k.", "10", ["1", "1000000000000000000"],
    B + "long long n;if(!(cin>>n))return 0;int k=0;__int128 p=1;while(p<n){p*=2;k++;}cout<<k<<'\\n';" + E))
PRACTICE.append(P(14, "a", "Sắp xếp mảng",
    "Cho n và n số nguyên. In ra mảng đã sắp xếp tăng dần.",
    "Dòng 1: n. Dòng 2: n số nguyên.", "In ra n số đã sắp xếp, cách nhau bởi dấu cách.",
    "5\n4 2 5 1 3", ["1\n42", "4\n-1 -5 0 2"],
    B + "int n;if(!(cin>>n))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];sort(a.begin(),a.end());for(int i=0;i<n;i++){if(i)cout<<' ';cout<<a[i];}cout<<'\\n';" + E))
PRACTICE.append(P(14, "b", "Đếm số phân biệt",
    "Cho n và n số nguyên. Đếm có bao nhiêu số phân biệt.",
    "Dòng 1: n (1 <= n <= 10^5). Dòng 2: n số nguyên.", "In ra số lượng số phân biệt.",
    "6\n4 2 4 1 2 3", ["1\n5", "5\n7 7 7 7 7"],
    B + "int n;if(!(cin>>n))return 0;set<long long>s;long long x;for(int i=0;i<n;i++){cin>>x;s.insert(x);}cout<<s.size()<<'\\n';" + E))
PRACTICE.append(P(15, "a", "Số xuất hiện nhiều nhất",
    "Cho n và n số nguyên. Tìm số lần xuất hiện nhiều nhất của một giá trị.",
    "Dòng 1: n. Dòng 2: n số nguyên.", "In ra số lần xuất hiện nhiều nhất.",
    "8\n1 2 2 3 3 3 4 4", ["1\n5", "5\n1 1 2 2 2"],
    B + "int n;if(!(cin>>n))return 0;map<long long,int>c;long long x;int best=0;for(int i=0;i<n;i++){cin>>x;best=max(best,++c[x]);}cout<<best<<'\\n';" + E))
PRACTICE.append(P(15, "b", "Đếm cặp tổng K",
    "Cho n, K và n số nguyên. Đếm số cặp (i, j), i < j, sao cho a[i] + a[j] = K.",
    "Dòng 1: n, K (|K| <= 10^9). Dòng 2: n số nguyên.", "In ra số cặp.",
    "5 7\n1 2 3 4 5", ["4 4\n2 2 2 2", "3 0\n-1 1 0"],
    B + "int n;long long K;if(!(cin>>n>>K))return 0;map<long long,long long>c;long long x,ans=0;for(int i=0;i<n;i++){cin>>x;auto it=c.find(K-x);if(it!=c.end())ans+=it->second;c[x]++;}cout<<ans<<'\\n';" + E))

PRACTICE.append(P(16, "a", "Tổng đoạn",
    "Cho mảng n số và q truy vấn. Mỗi truy vấn hỏi tổng đoạn [l, r] (1-based).",
    "Dòng 1: n, q. Dòng 2: n số. q dòng tiếp: l, r.",
    "Mỗi dòng in ra tổng của một truy vấn.",
    "5 2\n1 2 3 4 5\n1 3\n2 5", ["1 1\n100\n1 1", "3 2\n-1 2 -3\n1 3\n2 2"],
    B + "int n,q;if(!(cin>>n>>q))return 0;vector<long long>p(n+1,0);for(int i=1;i<=n;i++){cin>>p[i];p[i]+=p[i-1];}while(q--){int l,r;cin>>l>>r;cout<<p[r]-p[l-1]<<'\\n';}" + E))
PRACTICE.append(P(16, "b", "Cộng đoạn, in mảng",
    "Cho mảng n số 0 và q lần cộng v vào đoạn [l, r]. In ra mảng cuối cùng.",
    "Dòng 1: n, q. q dòng tiếp: l, r, v.",
    "In ra n số của mảng cuối cùng, cách nhau bởi dấu cách.",
    "5 2\n1 3 10\n2 5 5", ["1 1\n1 1 -7", "3 1\n1 3 100"],
    B + "int n,q;if(!(cin>>n>>q))return 0;vector<long long>d(n+2,0);while(q--){int l,r;long long v;cin>>l>>r>>v;d[l]+=v;d[r+1]-=v;}long long cur=0;for(int i=1;i<=n;i++){cur+=d[i];if(i>1)cout<<' ';cout<<cur;}cout<<'\\n';" + E))
PRACTICE.append(P(17, "a", "Tìm kiếm nhị phân",
    "Cho mảng đã sắp xếp tăng dần và số x. Tìm vị trí đầu tiên có giá trị >= x (0-based), hoặc -1 nếu không có.",
    "Dòng 1: n, x. Dòng 2: n số đã sắp xếp tăng dần.",
    "In ra vị trí tìm được hoặc -1.", "5 3\n1 3 5 7 9", ["3 10\n1 2 3", "4 1\n2 4 6 8"],
    B + "int n;long long x;if(!(cin>>n>>x))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];auto it=lower_bound(a.begin(),a.end(),x);cout<<(it==a.end()?-1:(int)(it-a.begin()))<<'\\n';" + E))
PRACTICE.append(P(17, "b", "Đếm số nhỏ hơn x",
    "Cho mảng đã sắp xếp tăng dần và số x. Đếm có bao nhiêu số < x.",
    "Dòng 1: n, x. Dòng 2: n số đã sắp xếp tăng dần.",
    "In ra số lượng.", "5 6\n1 3 5 7 9", ["3 0\n1 2 3", "4 100\n1 2 3 4"],
    B + "int n;long long x;if(!(cin>>n>>x))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];cout<<(lower_bound(a.begin(),a.end(),x)-a.begin())<<'\\n';" + E))
PRACTICE.append(P(18, "a", "Cặp tổng K (mảng đã sắp xếp)",
    "Cho mảng đã sắp xếp tăng dần và K. Đếm số cặp i < j có tổng bằng K.",
    "Dòng 1: n, K. Dòng 2: n số đã sắp xếp tăng dần, phân biệt.",
    "In ra số cặp.", "5 7\n1 2 3 4 5", ["2 3\n1 2", "6 10\n1 2 3 7 8 9"],
    B + "int n;long long K;if(!(cin>>n>>K))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];int l=0,r=n-1;long long d=0;while(l<r){long long s=a[l]+a[r];if(s==K){d++;l++;r--;}else if(s<K)l++;else r--;}cout<<d<<'\\n';" + E))
PRACTICE.append(P(18, "b", "Đoạn dài nhất tổng không vượt S",
    "Cho mảng n số dương và S. Tìm độ dài đoạn con liên tục dài nhất có tổng <= S.",
    "Dòng 1: n, S. Dòng 2: n số nguyên dương.", "In ra độ dài lớn nhất.",
    "5 7\n2 1 3 2 1", ["3 0\n1 2 3", "4 100\n10 20 30 40"],
    B + "int n;long long S;if(!(cin>>n>>S))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];int l=0,best=0;long long s=0;for(int r=0;r<n;r++){s+=a[r];while(s>S){s-=a[l++];}best=max(best,r-l+1);}cout<<best<<'\\n';" + E))
PRACTICE.append(P(19, "a", "Đổi tiền",
    "Đổi n nghìn bằng các tờ 50, 20, 10, 5, 1. Tìm số tờ ít nhất.",
    "Một số nguyên n (1 <= n <= 10^9).", "In ra số tờ ít nhất.", "87", ["1", "1000000000"],
    B + "long long n;if(!(cin>>n))return 0;long long d=0;for(long long c:{50,20,10,5,1}){d+=n/c;n%=c;}cout<<d<<'\\n';" + E))
PRACTICE.append(P(19, "b", "Xếp lịch hoạt động",
    "Cho n hoạt động, mỗi hoạt động có thời gian bắt đầu s và kết thúc e. Chọn nhiều hoạt động nhất sao cho không trùng nhau.",
    "Dòng 1: n. n dòng tiếp: s, e (0 <= s < e <= 10^9).",
    "In ra số hoạt động tối đa.", "4\n1 3\n2 5\n4 7\n6 8", ["1\n0 10", "3\n1 2\n2 3\n3 4"],
    B + "int n;if(!(cin>>n))return 0;vector<pair<long long,long long>>a(n);for(int i=0;i<n;i++)cin>>a[i].first>>a[i].second;sort(a.begin(),a.end(),[](auto&p,auto&q){return p.second<q.second;});long long last=-1;int d=0;for(auto&p:a){if(p.first>=last){d++;last=p.second;}}cout<<d<<'\\n';" + E))
PRACTICE.append(P(20, "a", "Liệt kê hoán vị",
    "Cho n. Liệt kê mọi hoán vị của 1..n theo thứ tự từ điển, mỗi hoán vị một dòng.",
    "Một số nguyên n (1 <= n <= 8).", "Mỗi dòng in một hoán vị, các số cách nhau bởi dấu cách.",
    "2", ["1", "3"],
    B + "int n;if(!(cin>>n))return 0;vector<int>a(n);iota(a.begin(),a.end(),1);do{for(int i=0;i<n;i++){if(i)cout<<' ';cout<<a[i];}cout<<'\\n';}while(next_permutation(a.begin(),a.end()));" + E))
PRACTICE.append(P(20, "b", "Đếm tập con tổng S",
    "Cho n số nguyên dương và S. Đếm số tập con (không cần liên tục) có tổng bằng S.",
    "Dòng 1: n, S. Dòng 2: n số nguyên dương (n <= 20).", "In ra số tập con.",
    "4 5\n1 2 3 4", ["3 0\n1 2 3", "5 10\n2 3 5 1 4"],
    B + "int n;long long S;if(!(cin>>n>>S))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];long long d=0;for(int mask=0;mask<(1<<n);mask++){long long s=0;for(int i=0;i<n;i++)if(mask>>i&1)s+=a[i];if(s==S)d++;}cout<<d<<'\\n';" + E))
PRACTICE.append(P(21, "a", "Số xuất hiện nhiều nhất (mode)",
    "Cho n số nguyên trong khoảng 0..100. Tìm số xuất hiện nhiều nhất; nếu có nhiều số cùng tần suất thì lấy số nhỏ nhất.",
    "Dòng 1: n. Dòng 2: n số.", "In ra số đó và số lần xuất hiện, cách nhau bởi dấu cách.",
    "7\n1 2 2 3 3 3 2", ["3\n5 5 5", "4\n0 100 0 100"],
    B + "int n;if(!(cin>>n))return 0;vector<int>c(101,0);int x;for(int i=0;i<n;i++){cin>>x;c[x]++;}int best=0;for(int v=1;v<=100;v++)if(c[v]>c[best])best=v;cout<<best<<' '<<c[best]<<'\\n';" + E))
PRACTICE.append(P(21, "b", "Số còn thiếu",
    "Cho n số phân biệt trong khoảng 1..n+1. Tìm số còn thiếu.",
    "Dòng 1: n. Dòng 2: n số.", "In ra số còn thiếu.", "4\n1 2 4 5", ["1\n2", "5\n1 2 3 4 5"],
    B + "int n;if(!(cin>>n))return 0;vector<int>seen(n+2,0);int x;for(int i=0;i<n;i++){cin>>x;seen[x]=1;}for(int v=1;v<=n+1;v++)if(!seen[v]){cout<<v<<'\\n';break;}" + E))
PRACTICE.append(P(22, "a", "Xếp học sinh theo điểm",
    "Cho n học sinh (tên không dấu, điểm). Xếp theo điểm giảm dần, điểm bằng thì tên tăng dần.",
    "Dòng 1: n. n dòng tiếp: tên và điểm.", "Mỗi dòng in tên và điểm theo thứ tự đã xếp.",
    "3\nAn 8\nBinh 9\nChi 7", ["2\nBinh 9\nAn 9", "1\nChi 10"],
    B + "int n;if(!(cin>>n))return 0;vector<pair<string,int>>a(n);for(int i=0;i<n;i++)cin>>a[i].first>>a[i].second;sort(a.begin(),a.end(),[](auto&p,auto&q){if(p.second!=q.second)return p.second>q.second;return p.first<q.first;});for(auto&p:a)cout<<p.first<<' '<<p.second<<'\\n';" + E))
PRACTICE.append(P(22, "b", "Xếp chuỗi theo độ dài",
    "Cho n chuỗi (không có khoảng trắng). Xếp theo độ dài tăng dần, dài bằng nhau thì theo thứ tự từ điển.",
    "Dòng 1: n. n dòng tiếp: một chuỗi.", "Mỗi dòng in một chuỗi theo thứ tự đã xếp.",
    "4\nbanana\napple\nkiwi\nfig", ["3\nzz\na\nmm", "1\nhello"],
    B + "int n;if(!(cin>>n))return 0;vector<string>a(n);for(int i=0;i<n;i++)cin>>a[i];sort(a.begin(),a.end(),[](const string&p,const string&q){if(p.size()!=q.size())return p.size()<q.size();return p<q;});for(auto&s:a)cout<<s<<'\\n';" + E))
PRACTICE.append(P(23, "a", "Nhân số lớn với số nhỏ",
    "Cho số nguyên không âm rất lớn A (tới 1000 chữ số) và số nguyên k. Tính A * k.",
    "Một dòng gồm A và k (0 <= k <= 10^9).", "In ra tích.",
    "123456789123456789 7", ["0 12345", "999999999999999999999999 999999999"],
    B + "string a;long long k;if(!(cin>>a>>k))return 0;if(k==0){cout<<0<<'\\n';return 0;}string r;long long c=0;for(int i=a.size()-1;i>=0;i--){long long t=(a[i]-'0')*k+c;r.push_back('0'+t%10);c=t/10;}while(c){r.push_back('0'+c%10);c/=10;}reverse(r.begin(),r.end());cout<<r<<'\\n';" + E))
PRACTICE.append(P(23, "b", "Số lớn chia hết cho 3?",
    "Cho số nguyên không âm rất lớn A (tới 1000 chữ số). In ra YES nếu A chia hết cho 3, NO nếu không.",
    "Một số nguyên lớn A.", "In ra YES hoặc NO.", "123", ["124", "999999999999999999999999999999"],
    B + "string a;if(!(cin>>a))return 0;int s=0;for(char ch:a)s+=ch-'0';cout<<(s%3==0?\"YES\":\"NO\")<<'\\n';" + E))
PRACTICE.append(P(24, "a", "Ba lô 0/1",
    "Cho n món đồ (trọng lượng w, giá trị v) và ba lô sức chứa W. Mỗi món lấy tối đa một lần. Tìm giá trị lớn nhất.",
    "Dòng 1: n, W. n dòng tiếp: w, v (1 <= n <= 100, 1 <= W <= 1000).",
    "In ra giá trị lớn nhất.", "3 5\n2 3\n3 4\n4 5", ["1 10\n5 100", "4 10\n5 10\n4 40\n6 30\n3 50"],
    B + "int n,W;if(!(cin>>n>>W))return 0;vector<int>dp(W+1,0);for(int i=0;i<n;i++){int w,v;cin>>w>>v;for(int c=W;c>=w;c--)dp[c]=max(dp[c],dp[c-w]+v);}cout<<dp[W]<<'\\n';" + E))
PRACTICE.append(P(24, "b", "Đổi tiền đếm cách",
    "Cho các mệnh giá xu và số tiền S. Đếm số cách đổi S dùng không giới hạn mỗi loại xu (thứ tự các xu không quan trọng).",
    "Dòng 1: n, S (số loại xu, số tiền). Dòng 2: n mệnh giá.",
    "In ra số cách.", "3 5\n1 2 5", ["1 0\n1", "2 4\n1 3"],
    B + "int n;long long S;if(!(cin>>n>>S))return 0;vector<int>c(n);for(int i=0;i<n;i++)cin>>c[i];vector<long long>dp(S+1,0);dp[0]=1;for(int coin:c)for(long long s=coin;s<=S;s++)dp[s]+=dp[s-coin];cout<<dp[S]<<'\\n';" + E))
PRACTICE.append(P(25, "a", "Dãy con tăng dài nhất",
    "Cho n và n số nguyên. Tìm độ dài dãy con tăng dài nhất (nghiêm ngặt).",
    "Dòng 1: n. Dòng 2: n số nguyên.", "In ra độ dài LIS.",
    "6\n10 9 2 5 3 7", ["1\n5", "5\n5 4 3 2 1"],
    B + "int n;if(!(cin>>n))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];vector<long long>d;for(long long x:a){auto it=lower_bound(d.begin(),d.end(),x);if(it==d.end())d.push_back(x);else *it=x;}cout<<d.size()<<'\\n';" + E))
PRACTICE.append(P(25, "b", "Dãy con giảm dài nhất",
    "Cho n và n số nguyên. Tìm độ dài dãy con giảm dài nhất (nghiêm ngặt).",
    "Dòng 1: n. Dòng 2: n số nguyên.", "In ra độ dài.",
    "6\n5 3 4 8 6 7", ["3\n1 2 3", "5\n9 8 7 6 5"],
    B + "int n;if(!(cin>>n))return 0;vector<long long>a(n);for(int i=0;i<n;i++)cin>>a[i];vector<int>dp(n,1);int best=1;for(int i=0;i<n;i++){for(int j=0;j<i;j++)if(a[j]>a[i])dp[i]=max(dp[i],dp[j]+1);best=max(best,dp[i]);}cout<<best<<'\\n';" + E))
PRACTICE.append(P(26, "a", "Đường đi trên lưới",
    "Lưới m x n, từ ô (1,1) tới ô (m,n), mỗi bước chỉ đi xuống hoặc sang phải. Đếm số đường.",
    "Một dòng gồm m, n (1 <= m, n <= 10).", "In ra số đường.",
    "3 3", ["1 1", "2 10"],
    B + "int m,n;if(!(cin>>m>>n))return 0;vector<vector<long long>>dp(m,vector<long long>(n,0));dp[0][0]=1;for(int i=0;i<m;i++)for(int j=0;j<n;j++){if(i>0)dp[i][j]+=dp[i-1][j];if(j>0)dp[i][j]+=dp[i][j-1];}cout<<dp[m-1][n-1]<<'\\n';" + E))
PRACTICE.append(P(26, "b", "Đường đi có chướng ngại vật",
    "Lưới m x n, ô 1 là chướng ngại vật. Đếm số đường từ (1,1) tới (m,n), chỉ đi xuống/phải.",
    "Dòng 1: m, n. m dòng tiếp: mỗi dòng n số 0/1.", "In ra số đường.",
    "3 3\n0 0 0\n0 1 0\n0 0 0", ["2 2\n0 0\n0 0", "2 2\n0 1\n0 0"],
    B + "int m,n;if(!(cin>>m>>n))return 0;vector<vector<int>>a(m,vector<int>(n));for(int i=0;i<m;i++)for(int j=0;j<n;j++)cin>>a[i][j];vector<vector<long long>>dp(m,vector<long long>(n,0));if(a[0][0]==0)dp[0][0]=1;for(int i=0;i<m;i++)for(int j=0;j<n;j++){if(a[i][j]==1){dp[i][j]=0;continue;}if(i>0)dp[i][j]+=dp[i-1][j];if(j>0)dp[i][j]+=dp[i][j-1];}cout<<dp[m-1][n-1]<<'\\n';" + E))
PRACTICE.append(P(27, "a", "Đếm đảo",
    "Cho lưới m x n gồm 0 (nước) và 1 (đất). Đếm số đảo (đất kề nhau theo 4 hướng).",
    "Dòng 1: m, n. m dòng tiếp: chuỗi n ký tự 0/1.", "In ra số đảo.",
    "4 5\n11000\n11000\n00100\n00011", ["1 1\n0", "3 3\n111\n111\n111"],
    B + "int m,n;if(!(cin>>m>>n))return 0;vector<string>a(m);for(int i=0;i<m;i++)cin>>a[i];vector<vector<int>>vis(m,vector<int>(n,0));int dx[4]={-1,1,0,0},dy[4]={0,0,-1,1};function<void(int,int)>dfs=[&](int x,int y){vis[x][y]=1;for(int d=0;d<4;d++){int nx=x+dx[d],ny=y+dy[d];if(nx<0||nx>=m||ny<0||ny>=n)continue;if(a[nx][ny]=='1'&&!vis[nx][ny])dfs(nx,ny);}};int dem=0;for(int i=0;i<m;i++)for(int j=0;j<n;j++)if(a[i][j]=='1'&&!vis[i][j]){dfs(i,j);dem++;}cout<<dem<<'\\n';" + E))
PRACTICE.append(P(27, "b", "Đường ngắn nhất trên lưới",
    "Cho lưới m x n gồm 0 (đi được) và 1 (tường). Tìm đường ngắn nhất từ (1,1) tới (m,n), mỗi bước đi 4 hướng. In ra -1 nếu không tới được.",
    "Dòng 1: m, n. m dòng tiếp: chuỗi n ký tự 0/1.",
    "In ra số bước ngắn nhất (số ô trên đường trừ 1) hoặc -1.",
    "3 3\n000\n010\n000", ["1 1\n0", "2 2\n01\n10"],
    B + "int m,n;if(!(cin>>m>>n))return 0;vector<string>a(m);for(int i=0;i<m;i++)cin>>a[i];vector<vector<int>>d(m,vector<int>(n,-1));queue<pair<int,int>>q;if(a[0][0]=='0'){d[0][0]=0;q.push({0,0});}int dx[4]={-1,1,0,0},dy[4]={0,0,-1,1};while(!q.empty()){auto[x,y]=q.front();q.pop();for(int k=0;k<4;k++){int nx=x+dx[k],ny=y+dy[k];if(nx<0||nx>=m||ny<0||ny>=n)continue;if(a[nx][ny]=='1'||d[nx][ny]!=-1)continue;d[nx][ny]=d[x][y]+1;q.push({nx,ny});}}cout<<d[m-1][n-1]<<'\\n';" + E))
PRACTICE.append(P(28, "a", "Số Fibonacci",
    "Cho n. Tính số Fibonacci thứ n (F(0) = 0, F(1) = 1).",
    "Một số nguyên n (0 <= n <= 90).", "In ra F(n).", "10", ["0", "90"],
    B + "int n;if(!(cin>>n))return 0;long long a=0,b=1;for(int i=0;i<n;i++){long long t=a+b;a=b;b=t;}cout<<a<<'\\n';" + E))
PRACTICE.append(P(28, "b", "Dãy con chung dài nhất",
    "Cho hai chuỗi s, t (chữ thường, độ dài <= 100). Tìm độ dài LCS của chúng.",
    "Hai dòng: s và t.", "In ra độ dài LCS.", "abcde\nace", ["abc\ndef", "aaaa\naa"],
    B + "string s,t;if(!(cin>>s>>t))return 0;int n=s.size(),m=t.size();vector<vector<int>>dp(n+1,vector<int>(m+1,0));for(int i=1;i<=n;i++)for(int j=1;j<=m;j++)dp[i][j]=s[i-1]==t[j-1]?dp[i-1][j-1]+1:max(dp[i-1][j],dp[i][j-1]);cout<<dp[n][m]<<'\\n';" + E))
PRACTICE.append(P(29, "a", "Đếm thành phần liên thông",
    "Cho đồ thị vô hướng n đỉnh, m cạnh. Đếm số thành phần liên thông.",
    "Dòng 1: n, m. m dòng tiếp: u, v.", "In ra số thành phần liên thông.",
    "5 3\n1 2\n2 3\n4 5", ["1 0", "4 6\n1 2\n1 3\n1 4\n2 3\n2 4\n3 4"],
    B + "int n,m;if(!(cin>>n>>m))return 0;vector<vector<int>>adj(n+1);for(int i=0;i<m;i++){int u,v;cin>>u>>v;adj[u].push_back(v);adj[v].push_back(u);}vector<int>vis(n+1,0);function<void(int)>dfs=[&](int u){vis[u]=1;for(int v:adj[u])if(!vis[v])dfs(v);};int dem=0;for(int u=1;u<=n;u++)if(!vis[u]){dfs(u);dem++;}cout<<dem<<'\\n';" + E))
PRACTICE.append(P(29, "b", "Đồ thị có liên thông không?",
    "Cho đồ thị vô hướng n đỉnh, m cạnh. In ra YES nếu đồ thị liên thông, NO nếu không.",
    "Dòng 1: n, m. m dòng tiếp: u, v.", "In ra YES hoặc NO.",
    "3 2\n1 2\n2 3", ["3 1\n1 2", "1 0"],
    B + "int n,m;if(!(cin>>n>>m))return 0;vector<vector<int>>adj(n+1);for(int i=0;i<m;i++){int u,v;cin>>u>>v;adj[u].push_back(v);adj[v].push_back(u);}vector<int>vis(n+1,0);queue<int>q;q.push(1);vis[1]=1;while(!q.empty()){int u=q.front();q.pop();for(int v:adj[u])if(!vis[v]){vis[v]=1;q.push(v);}}bool ok=true;for(int u=1;u<=n;u++)if(!vis[u])ok=false;cout<<(ok?\"YES\":\"NO\")<<'\\n';" + E))
PRACTICE.append(P(30, "a", "Khoảng cách ngắn nhất từ đỉnh 1",
    "Cho đồ thị vô hướng có trọng số không âm, n đỉnh, m cạnh. Tính khoảng cách ngắn nhất từ đỉnh 1 tới mọi đỉnh (in -1 nếu không tới được).",
    "Dòng 1: n, m. m dòng tiếp: u, v, w.", "In ra n số: khoảng cách tới đỉnh 1..n, cách nhau bởi dấu cách.",
    "4 4\n1 2 1\n1 3 4\n2 3 2\n3 4 1", ["1 0", "3 1\n1 2 5"],
    B + "int n,m;if(!(cin>>n>>m))return 0;vector<vector<pair<int,int>>>adj(n+1);for(int i=0;i<m;i++){int u,v,w;cin>>u>>v>>w;adj[u].push_back({v,w});adj[v].push_back({u,w});}const long long INF=(long long)4e18;vector<long long>d(n+1,INF);d[1]=0;using pli=pair<long long,int>;priority_queue<pli,vector<pli>,greater<pli>>pq;pq.push({0,1});while(!pq.empty()){auto[du,u]=pq.top();pq.pop();if(du!=d[u])continue;for(auto[v,w]:adj[u])if(d[v]>du+w){d[v]=du+w;pq.push({d[v],v});}}for(int i=1;i<=n;i++){if(i>1)cout<<' ';if(d[i]==INF)cout<<-1;else cout<<d[i];}cout<<'\\n';" + E))
PRACTICE.append(P(30, "b", "Đường ngắn nhất 1 tới n",
    "Cho đồ thị vô hướng có trọng số không âm. Tính khoảng cách ngắn nhất từ đỉnh 1 tới đỉnh n, in -1 nếu không tới được.",
    "Dòng 1: n, m. m dòng tiếp: u, v, w.", "In ra khoảng cách ngắn nhất hoặc -1.",
    "4 4\n1 2 1\n1 3 4\n2 3 2\n3 4 1", ["2 0", "3 3\n1 2 7\n2 3 8\n1 3 20"],
    B + "int n,m;if(!(cin>>n>>m))return 0;vector<vector<pair<int,int>>>adj(n+1);for(int i=0;i<m;i++){int u,v,w;cin>>u>>v>>w;adj[u].push_back({v,w});adj[v].push_back({u,w});}const long long INF=(long long)4e18;vector<long long>d(n+1,INF);d[1]=0;using pli=pair<long long,int>;priority_queue<pli,vector<pli>,greater<pli>>pq;pq.push({0,1});while(!pq.empty()){auto[du,u]=pq.top();pq.pop();if(du!=d[u])continue;for(auto[v,w]:adj[u])if(d[v]>du+w){d[v]=du+w;pq.push({d[v],v});}}cout<<(d[n]==INF?-1:d[n])<<'\\n';" + E))
PRACTICE.append(P(31, "a", "Tổng hợp: nguyên tố và tổng",
    "Cho n. Đếm số nguyên tố <= n, tính tổng của chúng và ƯCLN(n, tổng).",
    "Một số nguyên n (1 <= n <= 10^6).", "In ra ba số: số lượng, tổng, ƯCLN.",
    "20", ["1", "100"],
    B + "int n;if(!(cin>>n))return 0;vector<bool>pr(n+1,true);if(n>=0)pr[0]=false;if(n>=1)pr[1]=false;for(int i=2;1LL*i*i<=n;i++)if(pr[i])for(int j=i*i;j<=n;j+=i)pr[j]=false;long long dem=0,tong=0;for(int i=2;i<=n;i++)if(pr[i]){dem++;tong+=i;}cout<<dem<<' '<<tong<<' '<<std::gcd((long long)n,tong)<<'\\n';" + E))
PRACTICE.append(P(31, "b", "Tổng hợp: ƯCLN của mảng và số nguyên tố",
    "Cho n và n số nguyên dương. Tính ƯCLN của cả mảng và đếm có bao nhiêu số trong mảng là số nguyên tố.",
    "Dòng 1: n. Dòng 2: n số nguyên dương (mỗi số <= 10^6).",
    "In ra ƯCLN và số lượng số nguyên tố, cách nhau bởi dấu cách.",
    "4\n6 10 15 30", ["3\n2 3 5", "1\n1"],
    B + "int n;if(!(cin>>n))return 0;vector<int>a(n);int mx=0;for(int i=0;i<n;i++){cin>>a[i];mx=max(mx,a[i]);}vector<bool>pr(mx+1,true);if(mx>=0)pr[0]=false;if(mx>=1)pr[1]=false;for(int i=2;1LL*i*i<=mx;i++)if(pr[i])for(int j=i*i;j<=mx;j+=i)pr[j]=false;long long g=0;int dem=0;for(int x:a){g=std::gcd(g,(long long)x);if(x>=2&&pr[x])dem++;}cout<<g<<' '<<dem<<'\\n';" + E))

# ---------------------------------------------------------------- Build
def main():
    assert len(LESSONS) == 31, f"lessons: {len(LESSONS)}"
    ids = [l["id"] for l in LESSONS]
    assert ids == list(range(1, 32)), f"lesson ids: {ids}"
    for l in LESSONS:
        assert len(l["narration"]) >= 5, f"lesson {l['id']} narration {len(l['narration'])}"
        assert len(l["quiz"]) == 12, f"lesson {l['id']} quiz {len(l['quiz'])}"
        assert l["code"].strip() and l["codeOutput"] == ""
    assert len(PRACTICE) == 66, f"practice: {len(PRACTICE)}"
    for p in PRACTICE:
        assert len(p["hiddenInputs"]) == 2, p["id"]
    # Verify + capture lesson code outputs
    fails = []
    for l in LESSONS:
        ok, out, err = run_cpp(l["code"], l["codeInput"])
        if not ok:
            fails.append((l["id"], err[:300]))
        else:
            l["codeOutput"] = out
    if fails:
        print("LESSON CODE FAILURES:")
        for i, e in fails:
            print(f"  lesson {i}: {e}")
        sys.exit(1)
    # Verify practice refs, capture outputs
    problems = []
    for p in PRACTICE:
        ok, sample_out, err = run_cpp(p["ref"], p["sampleInput"])
        if not ok:
            print(f"PRACTICE REF FAILURE {p['id']}: {err[:300]}")
            sys.exit(1)
        hidden = []
        for h in p["hiddenInputs"]:
            ok2, out2, err2 = run_cpp(p["ref"], h)
            if not ok2:
                print(f"PRACTICE HIDDEN FAILURE {p['id']} input={h!r}: {err2[:300]}")
                sys.exit(1)
            hidden.append({"input": h, "expected": out2})
        problems.append({k: v for k, v in p.items() if k != "ref" and k != "hiddenInputs"})
        problems[-1]["sampleOutput"] = sample_out
        problems[-1]["hiddenTests"] = hidden
    data_dir = os.path.join(ROOT, "data")
    os.makedirs(data_dir, exist_ok=True)
    with open(os.path.join(data_dir, "lessons.json"), "w", encoding="utf-8") as f:
        json.dump(LESSONS, f, ensure_ascii=False, indent=2)
    with open(os.path.join(data_dir, "practice.json"), "w", encoding="utf-8") as f:
        json.dump(problems, f, ensure_ascii=False, indent=2)
    print(f"OK: {len(LESSONS)} lessons, all code samples compiled+ran.")
    print(f"OK: {len(problems)} practice problems, refs verified on sample + 2 hidden tests each.")
    print("Wrote data/lessons.json and data/practice.json")

if __name__ == "__main__":
    main()
