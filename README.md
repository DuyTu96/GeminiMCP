# GeminiMCP Hub v2.0 — Local Bridge MCP Server

**Local Bridge MCP Hub** chạy chuẩn **Streamable HTTP** (và hỗ trợ cả **Stdio**), cho phép **Gemini Web** (chế độ *Developer Mode → Connect to an MCP server*), **ChatGPT**, **Claude Web**, cũng như **Antigravity / Claude Code** kết nối trực tiếp về máy tính chứa project của bạn.

Mục tiêu: bạn ra lệnh và phân tích trực tiếp trên **Gemini Web** (dùng hạn mức gói Web/Ultra); khi cần đọc code, sửa file, tra cứu skill, gọi MCP khác trên máy hay chạy lệnh/nhờ agent dưới máy (`agy` / `claude`), Web sẽ gọi thẳng về **GeminiMCP Hub** trên máy bạn.

```text
  Gemini Web / ChatGPT / Claude Web (ra lệnh & suy luận bằng hạn mức Web)
             │
             ▼  HTTPS (ngrok / Cloudflare Tunnel)
  ┌────────────────────────────────────────────────────────────────┐
  │          GeminiMCP Hub (http://127.0.0.1:3333/mcp)             │
  │  • Xác thực: Bearer Token / X-MCP-Token / Secret URL Path      │
  │  • Workspace: list_dir, read_file, search_text, write/edit     │
  │  • Bridge: list_skills, read_skill, downstream MCP servers     │
  │  • Execution: run_command, delegate_local_agent (agy/claude)   │
  └──────────────────────────────┬─────────────────────────────────┘
                                 │
          ┌──────────────────────┴──────────────────────┐
          ▼                                             ▼
  Thư mục Project trên máy                 Antigravity / Claude Code
  (giới hạn trong ALLOWED_ROOTS)           (cũng có thể trỏ vào Hub)
```

---

## Hướng dẫn dành cho AI Agent khi cài đặt tự động

> **LƯU Ý CHO AI AGENT:** Khi người dùng yêu cầu cài đặt repo này, hãy làm đúng quy trình và **hỏi xác nhận người dùng** trước khi lưu cấu hình:
>
> 1. **Phạm vi thư mục (`ALLOWED_ROOTS`):** Hỏi người dùng muốn cho phép Hub truy cập những thư mục project nào (ngăn cách bằng `;` trên Windows hoặc `:` trên macOS/Linux).
> 2. **Quyền thao tác (Feature Toggles trong `.env`):** Hỏi người dùng muốn bật hay tắt:
>    - `ENABLE_WRITE_TOOLS` (tạo/sửa file)
>    - `ENABLE_SHELL_TOOLS` (chạy lệnh terminal)
>    - `ENABLE_LOCAL_AGENT` (gọi `agy` / `claude` / `codex` / `gemini` CLI dưới máy)
>    - `ENABLE_MCP_BRIDGE` (gọi tiếp các MCP server khác trong `mcp_config.json`)
> 3. **Bảo mật khi mở ra Internet (ngrok / Cloudflare Tunnel):**
>    - Luôn tạo sẵn `MCP_AUTH_TOKEN` ngẫu nhiên mạnh hoặc `MCP_SECRET_PATH` trong `.env` trước khi mở tunnel.
>    - Không bao giờ đưa `.env` hoặc token thật lên Git hay in ra tài liệu public.
> 4. **Nếu cũng nối vào Antigravity/Claude Code:** Hỏi người dùng muốn thêm Rule tự động gọi Hub cho **tất cả project (Global: `~/.gemini/config/GEMINI.md`)**, **chỉ riêng project hiện tại (`<project>/GEMINI.md`)**, hay **chỉ dùng trên Web / gọi thủ công**.
> 5. **Kiểm tra sau cài đặt:** Chạy `npm install` và `npm test` để xác nhận toàn bộ HTTP MCP + kiểm tra bảo mật **PASS**.

---

## Danh sách 12 Tool được cung cấp

### 1. Tổng quan hệ thống
- **`hub_status`**: Kiểm tra `ALLOWED_ROOTS`, các quyền đang bật/tắt, danh sách agent CLI đã cài (`agy`, `claude`, `codex`, `gemini`), số lượng skill và danh sách MCP server khác trên máy.

### 2. Đọc & tìm kiếm code
- **`list_dir`**: Liệt kê cây thư mục (tự bỏ qua `node_modules`, `.git`, file nhạy cảm).
- **`read_file`**: Đọc file text theo dòng (`startLine`, `maxLines`), tự chặn file nhị phân và file nhạy cảm (`.env*`, `*.key`, `*.pem`, ...).
- **`search_text`**: Tìm chuỗi hoặc regex trong toàn bộ project.

### 3. Tạo & chỉnh sửa code trực tiếp
- **`write_file`**: Tạo mới, ghi đè hoặc nối thêm nội dung file trong `ALLOWED_ROOTS`.
- **`edit_file`**: Sửa chính xác đoạn text (`target` → `replacement`) trong file đang có.

### 4. Cầu nối Skills & MCP khác trên máy
- **`list_skills`**: Quét các `SKILL.md` cục bộ (từ workspace `.agents/skills`, global `~/.gemini/config/skills`, plugins).
- **`read_skill`**: Đọc nội dung `SKILL.md` (hoặc file tài liệu tham khảo bên trong skill đó).
- **`list_downstream_mcps`**: Liệt kê các MCP server khác đã cấu hình trong `~/.gemini/config/mcp_config.json` (tự động bỏ qua chính mình để tránh vòng lặp) và xem schema tool của từng server.
- **`call_downstream_mcp`**: Gọi trực tiếp một tool bất kỳ trên MCP server khác đang cài trên máy.

### 5. Chạy lệnh & gọi Agent dưới máy
- **`run_command`**: Chạy lệnh PowerShell (Windows) / sh (macOS, Linux) trong thư mục project cho phép (có timeout và bộ lọc chặn lệnh phá hoại cơ bản).
- **`delegate_local_agent`**: Đẩy tác vụ phức tạp xuống agent CLI trên máy (`agy` — Antigravity CLI, `claude` — Claude Code, `codex`, `gemini`) theo chế độ `plan` (chỉ đọc), `accept-edits`, hoặc `auto`.

---

## Cách cài đặt & chạy

### Bước 1: Cài thư viện & cấu hình `.env`
```powershell
cd C:\Users\<YourUser>\Documents\GeminiMCP
npm install
copy .env.example .env
```

Mở file `.env` và cấu hình tối thiểu:
```env
HOST=127.0.0.1
PORT=3333

# Nên đặt 1 trong 2 (hoặc cả 2) trước khi mở Tunnel ra Internet:
MCP_AUTH_TOKEN=dat-mot-chuoi-bi-mat-dai-tai-day
MCP_SECRET_PATH=

# Giới hạn thư mục project được phép truy cập
ALLOWED_ROOTS=C:\Users\<YourUser>\Documents

# Bật/tắt từng nhóm quyền (true | false)
ENABLE_WRITE_TOOLS=true
ENABLE_SHELL_TOOLS=true
ENABLE_LOCAL_AGENT=true
ENABLE_MCP_BRIDGE=true
```

*(Server tự đọc lại `.env` nóng cho mỗi request, nên đổi quyền hoặc `ALLOWED_ROOTS` không cần khởi động lại.)*

### Bước 2: Chạy kiểm thử (Smoke Test)
```powershell
npm test
```

### Bước 3: Khởi động Hub (Streamable HTTP)
```powershell
npm start
```
Server sẽ lắng nghe tại `http://127.0.0.1:3333/mcp` (hoặc `/mcp/<MCP_SECRET_PATH>` nếu đặt `MCP_SECRET_PATH`) và healthcheck tại `http://127.0.0.1:3333/health`.

---

## Kết nối với Gemini Web (`gemini.google.com`)

### 1. Mở đường hầm HTTPS về cổng `3333`
Chọn **1 trong 2** công cụ:
- **Dùng ngrok** (có static domain miễn phí, 20.000 req & 1 GB/tháng):
  ```powershell
  ngrok http 3333
  ```
  *(Hoặc với static domain cố định: `ngrok http --url=<your-domain>.ngrok-free.app 3333`)*
- **Dùng Cloudflare Tunnel** (miễn phí, không giới hạn 1 GB / 20.000 req):
  ```powershell
  cloudflared tunnel --url http://127.0.0.1:3333
  ```

### 2. Gắn vào Gemini Web
1. Mở https://gemini.google.com → **Settings** → bật **`</> Developer Mode`**.
2. Chọn **Connect to an MCP server**.
3. Điền **MCP Server URL**:
   - Nếu dùng Header/Bearer Token: `https://<tunnel-domain>/mcp` và cấu hình token trong **Additional settings**.
   - Nếu client không hỗ trợ custom header: đặt `MCP_SECRET_PATH=<chuoi-bi-mat>` (hoặc truyền `?token=<MCP_AUTH_TOKEN>`) và dán URL tương ứng.
4. Bấm **Next** để kết nối — kiểm tra danh sách 12 tool hiện trong tab **Tool schemas** của Developer Mode.

> **Mẹo bảo mật:** Luôn giữ `HOST=127.0.0.1`, bật `MCP_AUTH_TOKEN` hoặc `MCP_SECRET_PATH`, giới hạn chặt `ALLOWED_ROOTS`, và **tắt tunnel (`Ctrl+C`) khi không dùng**.

---

## Kết nối thêm với Antigravity / Claude Code (Tùy chọn)

### Qua Streamable HTTP (cùng trỏ vào Hub đang chạy)
Thêm vào `~/.gemini/config/mcp_config.json` (xem mẫu [mcp_config.snippet.json](mcp_config.snippet.json)):
```json
{
  "mcpServers": {
    "gemini-mcp-hub": {
      "url": "http://127.0.0.1:3333/mcp"
    }
  }
}
```
### Hoặc qua Stdio (chạy cục bộ không cần mở HTTP)
```json
{
  "mcpServers": {
    "gemini-mcp-hub": {
      "command": "node",
      "args": ["C:/Users/<YourUser>/Documents/GeminiMCP/src/stdio-server.js"]
    }
  }
}
```
