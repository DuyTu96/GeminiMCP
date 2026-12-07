# GeminiMCP — Local MCP Worker Server cho Antigravity

MCP Server cục bộ (Stdio) cho phép **Antigravity** (hoặc bất kỳ MCP client nào) đẩy các tác vụ đọc nhiều file, review code, phân tích kiến trúc, hoặc viết nháp sang **Gemini API** (Google AI Studio) hoặc **Gemini CLI** chính thức — giúp tiết kiệm context và hạn mức của phiên làm việc chính.

---

## Hướng dẫn dành cho AI Agent khi cài đặt tự động

> **LƯU Ý CHO AI AGENT:** Khi người dùng yêu cầu bạn cài đặt hoặc cấu hình source `GeminiMCP` này, hãy thực hiện đầy đủ các bước dưới đây và **BẮT BUỘC hỏi xác nhận người dùng** các lựa chọn sau trước khi ghi file cấu hình:
>
> 1. **Phạm vi áp dụng Rule tự động gọi `gemini-worker`:**
>    Hỏi rõ người dùng muốn Antigravity **tự động gọi `gemini-worker`** theo phạm vi nào:
>    - **Tất cả mọi project (Global):** thêm mục Rule mẫu (ở phần *Cấu hình tự động gọi `gemini-worker`* bên dưới) vào `~/.gemini/config/GEMINI.md` (Windows: `C:\Users\<User>\.gemini\config\GEMINI.md`).
>    - **Chỉ riêng project hiện tại (Workspace):** thêm mục Rule mẫu vào `<project_root>/GEMINI.md` (nếu đã có file thì nối thêm vào cuối, không ghi đè mất nội dung cũ).
>    - **Không cài Rule tự động:** chỉ gọi `gemini-worker` khi người dùng chủ động nhắc trong chat.
> 2. **Phạm vi thư mục được phép đọc (`ALLOWED_ROOTS`) & Model mặc định:**
>    - Hỏi người dùng muốn giới hạn `ALLOWED_ROOTS` ở thư mục chứa các project nào (ngăn cách bằng `;` trên Windows hoặc `:` trên macOS/Linux).
>    - Model mặc định hiện là `gemini-4-hydrogen` (có thể hỏi người dùng giữ nguyên hay đổi sang dòng `flash` nhanh hơn).
> 3. **Bảo mật API Key:**
>    - Chạy `npm install` trong thư mục `GeminiMCP`, tạo sẵn `.env` từ `.env.example` (chừa trống `GEMINI_API_KEY=`), đăng ký `gemini-worker` vào `~/.gemini/config/mcp_config.json` (không để `GEMINI_API_KEY` rỗng trong `mcp_config.json` nếu key nằm trong `.env`).
>    - Nhắc người dùng **tự dán `GEMINI_API_KEY` vào file `.env`** (không yêu cầu gửi API key lên khung chat).
> 4. **Kiểm tra sau cài đặt:**
>    Chạy `npm test` trong thư mục `GeminiMCP`, sau đó nhắc người dùng reload MCP Servers trong Antigravity (**Additional Options (...) > MCP Servers**).

---

## Tính năng & Danh sách Tool

1. **`gemini_ask`**
   - Gửi prompt tới Gemini worker, có thể đính kèm danh sách `files` cục bộ để worker tự đọc file trên máy (Antigravity không cần tự nạp hết file vào context chính).
2. **`gemini_review_files`**
   - Quét cả thư mục (lọc theo đuôi file, bỏ qua `node_modules`, `.git`, binary) hoặc danh sách file cụ thể để review, tìm bug, tóm tắt kiến trúc.
3. **`gemini_agent_task`**
   - Worker đọc-chỉ (read-only) nhiều bước: tự gọi `list_dir`, `search_text`, `read_file` trong `workspaceDir` để nghiên cứu codebase và trả về báo cáo / kế hoạch sửa đổi hoàn chỉnh.
4. **`gemini_status`**
   - Kiểm tra cấu hình hiện tại, trạng thái sẵn sàng của Gemini API Key / Gemini CLI và danh sách model khuyến nghị.
5. **`gemini_usage_stats`**
   - Xem thống kê số request, số token (`prompt`, `cached`, `output`, `total`) và tỷ lệ **cache hit (%)** của phiên chạy hiện tại.

### Cơ chế an toàn tích hợp
- Mặc định luôn **chặn đọc các file nhạy cảm** (`.env*`, `*.pem`, `*.key`, `id_rsa`, `credentials*.json`, ...).
- Hỗ trợ `ALLOWED_ROOTS` để giới hạn thư mục được phép truy cập và chặn path traversal (`..`).
- Chỉ cấp quyền **đọc (read-only)** cho worker để tránh sửa nhầm mã nguồn ngoài ý muốn.

---

## Cách thiết lập

### Bước 1: Cài thư viện
```powershell
cd C:\Users\<YourUser>\Documents\GeminiMCP
npm install
```

### Bước 2: Chọn Backend

#### Cách A: Dùng Gemini API Key (Khuyên dùng — nhanh, ổn định & đầy đủ tính năng nhất)
1. Lấy API key tại: https://aistudio.google.com/apikey
2. Copy `.env.example` thành `.env` trong thư mục `GeminiMCP` và điền key:
   ```env
   GEMINI_BACKEND=api
   GEMINI_API_KEY=AIza...
   GEMINI_DEFAULT_MODEL=gemini-4-hydrogen
   ALLOWED_ROOTS=C:\Users\<YourUser>\Documents
   ```

#### Cách B: Dùng Gemini CLI (Tùy chọn)
> **Lưu ý:** Google đã ngừng hỗ trợ đăng nhập tài khoản cá nhân (*Gemini Code Assist for individuals*) trên `gemini-cli`, nên CLI hiện cũng cần xác thực bằng **Gemini API Key** hoặc **Vertex AI**. Với người dùng cá nhân, **Cách A** gọi trực tiếp API sẽ nhanh hơn và không cần cài `gemini-cli`.

Nếu vẫn muốn chạy qua CLI (ví dụ với Vertex AI):
```powershell
npm install -g @google/gemini-cli
```
và đặt `GEMINI_BACKEND=cli` trong `.env` / `mcp_config.json`.

---

## Bước 3: Kết nối vào Antigravity

Mở file cấu hình MCP toàn cục của Antigravity tại:
- Windows: `C:\Users\<User>\.gemini\config\mcp_config.json`
- macOS / Linux: `~/.gemini/config/mcp_config.json`

Thêm mục `"gemini-worker"` vào trong `"mcpServers"` (nhớ giữ nguyên các server khác nếu đã có):

```json
{
  "mcpServers": {
    "gemini-worker": {
      "command": "node",
      "args": [
        "C:/Users/<YourUser>/Documents/GeminiMCP/src/index.js"
      ],
      "env": {
        "GEMINI_BACKEND": "api",
        "ALLOWED_ROOTS": "C:\\Users\\<YourUser>\\Documents"
      }
    }
  }
}
```
*(Nếu lưu `GEMINI_API_KEY` trong file `.env`, không cần khai báo `GEMINI_API_KEY` trong `mcp_config.json`.)*

Sau khi lưu, mở **Additional Options (...) > MCP Servers** trong Antigravity và bấm **Reload / Refresh** (hoặc khởi động lại Antigravity).

---

## Chọn & đổi Model Gemini

### Danh sách các model phổ biến (Gemini API)

| Nhóm | Tên model | Phù hợp cho |
|---|---|---|
| **Mặc định (Gemini 4)** | `gemini-4-hydrogen` | Suy luận sâu, phân tích kiến trúc, review/debug phức tạp *(thinking sâu nên thời gian phản hồi chậm hơn dòng Flash)* |
| **Gemini 4 khác** | `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon` | Suy luận mạnh, code & phân tích phức tạp |
| **Cân bằng (Flash)** | `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash` | Tốc độ nhanh, chất lượng đọc/review code tốt |
| **Siêu nhanh / nhẹ** | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | Đọc nhanh, tóm tắt, viết nháp, tối ưu cho free tier |
| **Dòng Pro** | `gemini-3.1-pro-preview`, `gemini-pro-latest` | Suy luận sâu, tác vụ nhiều bước |

*(Lưu ý: Khả năng gọi từng model phụ thuộc vào gói/hạn mức của API key trên Google AI Studio. Nếu model nào báo lỗi `404` hoặc hết quota, hãy chuyển sang model khác trong bảng trên — ví dụ `gemini-3.5-flash-lite` hoặc `gemini-3.8-flash`.)*

### Cách chọn model khi dùng
1. **Chọn ngay theo từng lần gọi trong chat (không cần sửa file):**
   Cả 3 tool `gemini_ask`, `gemini_review_files`, `gemini_agent_task` đều nhận tham số `model`. Ví dụ:
   - *"Nhờ `gemini-worker` dùng `gemini-3.5-flash-lite` tóm tắt nhanh thư mục `src/`."*
   - *"Nhờ `gemini-worker` dùng `gemini-4-neon` review lỗi logic trong `physics.py`."*
2. **Đổi model mặc định lâu dài:**
   Sửa dòng `GEMINI_DEFAULT_MODEL=...` trong file `.env` (ví dụ `GEMINI_DEFAULT_MODEL=gemini-4-hydrogen`).
   *(Server tự đọc lại `.env` cho mỗi lần gọi tool — miễn là bạn không ghi cứng `GEMINI_DEFAULT_MODEL` trong `mcp_config.json` — nên chỉ cần lưu `.env` là có hiệu lực ngay, không cần khởi động lại Antigravity.)*

---

## Bước 4: Cấu hình tự động gọi `gemini-worker` (Tùy chọn)

Mặc định, Antigravity sẽ chỉ gọi `gemini-worker` khi bạn nhắc. Nếu muốn Antigravity **tự động đẩy các tác vụ đọc/khảo sát nặng sang `gemini-worker`**, thêm đoạn Rule sau vào:
- **Tất cả mọi project (Global):** `~/.gemini/config/GEMINI.md`
- **Hoặc chỉ riêng 1 project (Workspace):** `<project_root>/GEMINI.md`

```markdown
## Gemini Worker MCP Delegation

When the `gemini-worker` MCP server is available, proactively delegate read-heavy or broad exploration tasks to it to conserve primary context and quota:

- **Use `gemini_agent_task`** when exploring an unfamiliar codebase, tracing behavior across 4+ files, investigating complex bugs across modules, or drafting an implementation plan from multiple files.
- **Use `gemini_review_files`** when reviewing a folder/module, auditing for bugs, or summarizing multiple files at once.
- **Use `gemini_ask`** (with `files`) when analyzing large specific files or generating rough drafts/summaries without loading full file contents into the main conversation.
- **Keep direct tools** (`read_file`, `edit_file`, `run_command`) for small targeted lookups (1–3 files), exact code edits, and running builds/tests.
- Choose model by task complexity: default (`gemini-4-hydrogen`) for deep reasoning/complex debugging, `gemini-3.8-flash` for balanced code review, or `gemini-3.5-flash-lite` for fast reading/summaries.
```

---

## Kiểm tra nhanh (Smoke Test)

```powershell
cd C:\Users\<YourUser>\Documents\GeminiMCP
npm test
```
