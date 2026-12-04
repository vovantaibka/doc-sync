# docsync

Giữ cho cùng một nội dung tài liệu nằm ở nhiều nơi (Markdown và code comment) luôn đồng nhất. Bạn chọn mức độ tự động: từ kiểm soát chặt (mọi thay đổi phải duyệt) tới tin tưởng hoàn toàn (công cụ tự xử lý).

## Cài đặt

docsync chạy trên Windows, Ubuntu (và các bản Linux khác) và macOS. Cần **Node.js 20 trở lên** và **Git**. Cài CLI một lần cho cả máy, rồi bật cho từng dự án (giống `codegraph init`). Kiểm tra phiên bản đang có bằng `node --version` và `git --version`.

### Windows

1. Cài Node.js LTS và Git (bỏ qua nếu đã có), rồi **mở lại** PowerShell để PATH được cập nhật:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   winget install Git.Git
   ```

   Hoặc tải bộ cài từ [nodejs.org](https://nodejs.org) và [git-scm.com](https://git-scm.com/download/win). Git for Windows có sẵn `sh`, là thứ git dùng để chạy pre-commit hook.

2. Build và cài docsync. Windows PowerShell 5.1 không hiểu `&&`, nên chạy từng dòng một:

   ```powershell
   git clone https://github.com/vovantaibka/doc-sync.git
   cd doc-sync
   npm install
   npm pack
   npm install -g .\docsync-0.1.0.tgz
   ```

3. Kiểm tra bằng `docsync help`. Nếu PowerShell báo *running scripts is disabled on this system*, cho phép script cục bộ cho riêng tài khoản của bạn, hoặc gọi `docsync.cmd` thay cho `docsync`:

   ```powershell
   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
   ```

### Ubuntu / Debian

Node trong kho `apt` của Ubuntu thường quá cũ (22.04 có Node 12, 24.04 có Node 18). Cách nên dùng là [nvm](https://github.com/nvm-sh/nvm): cài vào thư mục nhà, nên `npm install -g` không cần `sudo`. Số phiên bản nvm mới nhất có trên trang của nvm.

```sh
sudo apt update && sudo apt install -y git curl
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install --lts
```

Build và cài docsync:

<!-- docsync:unit=build-install source -->
```sh
git clone https://github.com/vovantaibka/doc-sync.git && cd doc-sync
npm install && npm pack
npm install -g ./docsync-0.1.0.tgz
docsync help
```
<!-- /docsync -->

Nếu bạn dùng Node cài bằng `apt` hoặc NodeSource và `npm install -g` báo `EACCES`, đừng dùng `sudo npm`. Hãy chuyển thư mục global về thư mục nhà:

```sh
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

### macOS

Dùng [Homebrew](https://brew.sh) (hoặc nvm như trên Ubuntu). Git cũng có sẵn khi cài Xcode Command Line Tools (`xcode-select --install`).

```sh
brew install node git
```

Build và cài docsync:

<!-- docsync:unit=build-install -->
```sh
git clone https://github.com/vovantaibka/doc-sync.git && cd doc-sync
npm install && npm pack
npm install -g ./docsync-0.1.0.tgz
docsync help
```
<!-- /docsync -->

### Bật cho một dự án (mọi nền tảng)

```sh
cd <dự án>
docsync init --hook               # thêm --trust strict|balanced|auto nếu cần
```

`init` tạo `.docsync/config.json` và `.docsync/.gitignore`. `init` cũng cài sẵn hướng dẫn cho AI agent viết tài liệu, vì phần lớn tài liệu bây giờ được viết cùng AI (xem [Viết tài liệu cùng AI agent](#viết-tài-liệu-cùng-ai-agent)). Nếu dự án không dùng AI agent, thêm `--no-agents` để bỏ qua bước này. Cờ `--hook` cài git pre-commit hook.

Giống codegraph, mọi lệnh đều chạy được từ thư mục con: docsync tìm thư mục gần nhất phía trên có `.docsync/`, nếu không có thì dùng thư mục gốc của git.

Nếu muốn cả team và CI dùng cùng một phiên bản, cài tarball vào từng dự án bằng `npm install -D <đường dẫn tới docsync-x.y.z.tgz>` rồi gọi `npx docsync`. Chưa hỗ trợ `npm install github:vovantaibka/doc-sync`: repo không chứa bản build `dist/`, và npm 11 không build được git dependency này. Hook tự dùng bản cài global nếu có, nếu không thì gọi `npx`.

Cập nhật lên bản mới: vào thư mục `doc-sync`, chạy `git pull`, rồi lặp lại `npm install`, `npm pack` và `npm install -g` như trên. Sau đó chạy `docsync hook install --force` trong từng dự án đã bật hook.

Gỡ cài đặt (mọi nền tảng): `npm uninstall -g docsync`, và trong từng dự án chạy `docsync hook uninstall`.

### Khác biệt giữa các nền tảng

- **Git hook** luôn chạy bằng `sh`, kể cả trên Windows (dùng `sh` của Git for Windows). Các git client có giao diện (GitHub Desktop, Sourcetree, git trong VS Code) thường chạy hook với PATH ngắn, không có `node` hay `docsync`. Vì vậy hook nhớ sẵn đường dẫn tới `node` và docsync lúc bạn chạy `docsync hook install`. Nếu sau đó bạn đổi phiên bản Node (ví dụ bằng nvm) hoặc chuyển chỗ cài docsync, hãy chạy lại `docsync hook install --force`.
- **Rewriter** chạy qua shell của hệ điều hành: `cmd.exe` trên Windows, `/bin/sh` trên Linux và macOS. Để một config dùng được cho cả team, hãy viết lệnh dạng `node scripts/rewrite.mjs` (chạy giống nhau ở mọi nơi), đừng dùng cú pháp riêng của một shell.
- **`docsync graph --open`** mở file bằng `explorer.exe` trên Windows, `open` trên macOS và `xdg-open` trên Linux. Trên máy chủ không có giao diện hoặc trong WSL, nếu lệnh mở không chạy được thì docsync in ra đường dẫn để bạn tự mở.
- **Tên file trong `accept` và `promote`** không phân biệt hoa thường trên Windows và macOS (`readme.md` khớp với `README.md`), nhưng có phân biệt trên Linux.
- **Xuống dòng**: docsync giữ nguyên kiểu xuống dòng sẵn có của từng file (CRLF hoặc LF).
- `docsync watch` cần Node 20+ trên Linux, vì theo dõi thư mục con chỉ có từ phiên bản đó.

## Đánh dấu nội dung

Mỗi **unit** là một nội dung cần thống nhất. Đúng một chỗ được đánh dấu `source`, các chỗ khác là bản sao.

```md
<!-- docsync:unit=install source -->
1. Install Node.js 20+
2. Run `npm install`
<!-- /docsync -->
```

```ts
// docsync:unit=install
// (docsync sẽ điền nội dung)
// /docsync

/**
 * docsync:unit=install mode=derived
 * Cần Node 20+ rồi chạy npm install.
 * /docsync
 */
```

Hỗ trợ các comment `//`, `#`, `--`, `/* */` và JSDoc ` * `. Marker nằm trong fenced code block của Markdown được bỏ qua.

docsync không bao giờ ghi một nội dung làm đổi nghĩa file xung quanh. Nếu nội dung mới chứa `*/` (ví dụ glob `src/**/*.ts`) mà bản sao nằm trong comment `/* */`, hoặc chứa marker hay fence chưa đóng, thì bản sao đó được giữ nguyên và báo "need a person". Khi đó hãy đổi bản sao sang comment `//`, hoặc viết lại nội dung ở source.

| Thuộc tính | Ý nghĩa |
|---|---|
| `unit=<id>` | Bắt buộc. Chữ, số, `.`, `_`, `-` |
| `source` | Bản gốc. Mỗi unit có đúng một bản |
| `mode=exact` (mặc định) | Bản sao y nguyên, docsync tự ghi lại được |
| `mode=derived` | Bản diễn đạt lại. Người sửa tay rồi `accept`, hoặc để rewriter làm ở mức `auto` |
| `trust=strict\|balanced\|auto` | Chỉ đặt trên marker `source`: cố định mức trust cho riêng unit này |

## Viết tài liệu cùng AI agent

Nếu không được hướng dẫn, AI agent thường copy-paste một đoạn tài liệu sang chỗ khác mà không gắn marker, hoặc tự gõ marker sai cú pháp comment. docsync xử lý chuyện này ở hai lớp.

**Hướng dẫn.** `docsync init` cài sẵn phần này (bỏ qua bằng `--no-agents`). Với dự án đã chạy `init` từ trước, chạy `docsync agents`. Phần hướng dẫn gồm:

- Một đoạn ngắn trong `CLAUDE.md`, hoặc `AGENTS.md` nếu dự án đã có file này. Đoạn này dặn agent ba việc: tra unit có sẵn trước khi viết, sửa ở source, và chạy `dupes` rồi `check` trước khi xong việc.
- Skill `.claude/skills/docsync/SKILL.md` cho Claude Code, chỉ cài khi dự án dùng `CLAUDE.md` hoặc có thư mục `.claude/`. Claude Code tự nạp skill này khi viết hoặc sửa tài liệu.
- Bản đầy đủ của hướng dẫn: `docsync guide` in ra cho mọi agent đọc được. Hướng dẫn nói rõ chỗ nào nên làm source, khi nào dùng `exact` và khi nào dùng `derived`, và cách đặt tên unit.

Chạy lại `docsync agents` sau khi cập nhật docsync để làm mới cả hai file.

**Công cụ để agent không phải tự gõ marker:**

```sh
docsync list --format json                      # các unit đang có, source ở đâu, dòng đầu nội dung
docsync show install                            # nội dung source và các bản sao của một unit
docsync insert install src/cli.ts:12            # chèn bản sao exact trước dòng 12, đúng cú pháp comment của file
docsync insert install docs/vi.md --mode derived  # bản diễn đạt lại: sửa lời rồi "docsync accept"
docsync mark install README.md:20-24 --source   # biến các dòng có sẵn thành source của unit mới
docsync mark install docs/setup.md:3-7          # nối một đoạn đang lặp lại thành bản sao của unit
docsync dupes README.md docs/setup.md           # các đoạn lặp lại ở nhiều nơi mà chưa có marker
```

`insert` và `mark` chọn kiểu comment theo đuôi file: `//` cho TS/JS/Go/Rust/..., `#` cho Python/Shell/YAML, `--` cho SQL/Lua, `/* */` cho CSS. Khi bọc dòng có sẵn, `mark` dùng lại kiểu comment của chính những dòng đó, kể cả dòng ` * ` của JSDoc. Muốn chọn kiểu khác thì thêm `--comment //|#|--|/*`. Trước khi ghi, hai lệnh này đọc lại kết quả. Nếu block mới không đọc lại được đúng như dự kiến (nằm trong một block khác, nằm trong code fence của Markdown, hoặc nội dung có `*/` mà đích là comment `/* */`), thì không ghi gì cả. Chèn bản sao vào file đã có bản sao khác của cùng unit thì key `file#n` trong lock được dịch theo.

`dupes` so sánh từng dòng tài liệu: dòng Markdown, và dòng comment trong code. Nó bỏ qua ký tự comment và khoảng trắng, nên một đoạn README bị chép vào comment cũng được tìm ra. Mặc định một đoạn phải dài ít nhất 3 dòng và 60 ký tự (đổi bằng `--min-lines` và `--min-chars`). Truyền tên file để chỉ xem các đoạn có liên quan tới file đó. Marker đặt trong code fence của Markdown bị bỏ qua, nên một block phải bao trọn cả fence. Nếu đoạn lặp chiếm trọn một fence, `dupes` báo luôn các dòng của fence đó, để có thể `mark` ngay. Nếu đoạn lặp chỉ là một phần của fence, `dupes` ghi chú là cần tách fence ra trước. Lệnh luôn exit 0, vì có những đoạn được lặp lại có chủ đích.

## Mức trust: kiểm soát chặt hay tin tưởng hoàn toàn

Đặt trong `.docsync/config.json` (tạo bằng `docsync init --trust <mức>`):

```json
{
  "trust": "balanced",
  "units": { "env-vars": { "trust": "strict" } },
  "rewriter": { "command": "node scripts/rewrite-doc.mjs" }
}
```

| Tình huống | `strict` | `balanced` (mặc định) | `auto` |
|---|---|---|---|
| Source đổi, bản exact chưa đổi (STALE) | Lên kế hoạch, ghi khi có `--yes` | Tự ghi | Tự ghi |
| Bản exact bị sửa tay, source không đổi (DIVERGED) | Người quyết | Người quyết | Tự lấy bản sửa làm source mới rồi lan ra các bản khác. Nếu nhiều bản bị sửa khác nhau thì dừng lại hỏi người |
| Cả source và bản sao cùng đổi (CONFLICT) | Người quyết | Người quyết | Source thắng. Nội dung bị ghi đè được lưu vào history |
| Bản derived lệch | Người sửa và `accept` | Người sửa và `accept` | Gọi rewriter để viết lại. Chưa cấu hình rewriter thì để người làm |
| Một bản sao biến mất khỏi dự án | `check` báo lỗi | Cảnh báo | Cảnh báo |

Mức hiệu lực được xét theo thứ tự: `trust=` trên marker source, rồi `units.<id>.trust`, rồi `trust` chung. Cờ `--trust` trên dòng lệnh **chỉ siết chặt hơn, không bao giờ nới lỏng** mức đã cấu hình, nên CI hay một lệnh chạy tay không thể vượt qua mức `strict` của team.

**Rewriter** là một lệnh shell tùy chọn: nhận JSON qua stdin `{unit, file, line, previousSource, source, copy}` và in nội dung mới của bản sao ra stdout. Bạn có thể nối nó với một LLM.

Lệnh này nằm trong config của repo và chạy với quyền của bạn, nên clone một repo về **không đủ** để nó chạy: mỗi máy phải duyệt đúng lệnh đó bằng `docsync rewriter allow`, sau khi đã đọc nó (xem bằng `docsync rewriter`). Phần duyệt lưu ngoài repo, ở `~/.docsync/approved-rewriters.json` (đổi chỗ bằng biến môi trường `DOCSYNC_HOME`), nên một commit không thể tự thêm hay sửa nó. Lệnh trong config đổi thì phải duyệt lại. Chưa duyệt thì bản derived được báo "need a person", không có gì chạy. Thu hồi bằng `docsync rewriter revoke`.

Mọi thay đổi docsync tự làm đều ghi vào `.docsync/history.jsonl`, kèm nội dung cũ. Xem bằng `docsync log` (thêm `--verbose` để xem chi tiết từng thay đổi).

## Unit sinh từ lệnh

Có những nội dung không nằm trong Markdown hay comment, mà do code in ra: output của `--help`, danh sách tùy chọn, một schema. Với những nội dung này, source của unit là **output của một lệnh**, khai báo trong `.docsync/config.json`:

```json
{
  "trust": "balanced",
  "units": { "cli-help": { "command": "node dist/src/cli.js help", "timeoutMs": 60000 } }
}
```

Mọi marker của unit đó đều là bản sao. Không marker nào được đánh dấu `source`. Thêm bản sao bằng `docsync insert cli-help README.md:40`, hoặc nối một đoạn có sẵn bằng `docsync mark cli-help README.md:40-60`. Đoạn viết lại bằng lời khác hoặc là bản dịch thì dùng `--mode derived`. Khi output đổi, `check` báo bản exact là STALE và `sync` ghi lại. Bản derived được báo để người viết lại rồi `accept`.

- **Duyệt lệnh**: giống rewriter, mỗi máy phải duyệt đúng lệnh cho từng unit bằng `docsync commands allow`, sau khi đã đọc lệnh bằng `docsync commands`. Lệnh đổi thì phải duyệt lại. Thu hồi bằng `docsync commands revoke`. Máy chưa duyệt không chạy lệnh mà so các bản sao với output đã lưu trong `lock.json` ở lần sync trước, kèm một cảnh báo. Vì vậy trong CI, hãy duyệt lệnh một cách tường minh trước khi `check`:
  ```yaml
  - run: npm ci && npm run build
  - run: npx docsync commands allow && npx docsync check --format github
  ```
- **docsync không ghi vào source**: bản sao bị sửa tay được báo là "change what that command prints". Ở mức `auto`, bản sao đó bị trả về output của lệnh, và `promote` bị từ chối.
- Lệnh chạy ở thư mục gốc của dự án, qua shell của hệ điều hành, với `NO_COLOR=1`. Mã màu ANSI được bỏ đi. Lệnh phải exit 0 và in ra ít nhất một dòng. Lệnh chạy ở mỗi `check` và `sync` (kể cả trong hook), nên hãy chọn lệnh nhanh, và lệnh phải phản ánh code hiện tại: nếu lệnh đọc từ `dist/` thì phải build trước.

## Unit giá trị

Loại lệch phổ biến nhất không nằm ở cả một đoạn văn, mà ở một sự thật nhỏ được nhắc lại trong nhiều câu khác nhau. Ví dụ phiên bản Node tối thiểu xuất hiện ở `engines` trong `package.json`, trong câu "Cần Node.js 20 trở lên" của README và trong ma trận CI. Không đặt marker được vào JSON, và marker cũng không nằm gọn giữa một câu. Vì vậy, unit giá trị xác định từng chỗ bằng một regular expression, và capture group đầu tiên chính là giá trị:

```json
{
  "units": {
    "node-min": {
      "value": {
        "source": { "file": "package.json", "pattern": "\"node\": \">=(\\d+)\"" },
        "uses": [
          { "file": "README.md", "pattern": "Node\\.js (\\d+) trở lên" },
          { "file": ".github/workflows/test.yml", "pattern": "include:\\s*- \\{ os: [\\w-]+, node: (\\d+) \\}" }
        ]
      }
    }
  }
}
```

- Pattern của `source` phải khớp đúng một chỗ. Mỗi chỗ một pattern trong `uses` khớp là một bản sao: một pattern có thể khớp nhiều chỗ trong file, và mỗi chỗ đều là một bản sao.
- Các bản sao dùng chung cơ chế với unit thường: lock, mức trust, STALE/DIVERGED/CONFLICT, history và `promote`. Riêng `accept`, `insert` và `mark` không áp dụng cho unit giá trị. Khi `sync` ghi, docsync chỉ thay đúng phần giá trị và giữ nguyên câu văn xung quanh.
- Trước khi ghi, docsync chạy lại pattern trên nội dung mới. Nếu giá trị mới không còn khớp (ví dụ `22.1` trong khi pattern chỉ nhận `(\d+)`), docsync không ghi gì mà báo "need a person".
- Nếu một pattern không còn khớp chỗ nào, `check` báo lỗi "was the sentence reworded?". Một câu bị viết lại vì thế không thể lặng lẽ thoát khỏi việc kiểm tra. Khi đó hãy sửa pattern theo câu mới.
- Pattern là regular expression của JavaScript, chạy trên toàn bộ file, kể cả qua nhiều dòng. Viết pattern sát với câu văn để không khớp nhầm, ví dụ chỉ khớp dòng đầu tiên của ma trận CI như ở trên.

## Lệnh

<!-- docsync:unit=cli-help mode=derived -->
```sh
docsync init [--trust strict|balanced|auto] [--hook] [--no-agents]
docsync agents                              # hướng dẫn cho AI: đoạn trong CLAUDE.md/AGENTS.md + skill Claude Code
docsync guide                               # in hướng dẫn viết tài liệu cho AI agent
docsync check [--format text|json|github]   # exit 1 nếu còn lệch (dùng trong CI)
docsync sync [--dry-run] [--yes] [--force]  # sửa những gì mức trust cho phép; --yes duyệt unit strict
docsync accept <unit> [file#n]              # xác nhận bản derived đã được sửa theo source
docsync promote <unit> <file>               # lấy một bản sao làm source mới rồi sync
docsync watch                               # tự sync mỗi khi lưu file
docsync hook install                        # git pre-commit: sync, stage các bản đã sửa, chặn commit nếu còn lệch
docsync rewriter [allow|revoke]             # xem, duyệt hoặc thu hồi lệnh rewriter trên máy này
docsync commands [allow [unit...]|revoke]   # xem, duyệt hoặc thu hồi các lệnh sinh unit trên máy này
docsync graph [--format html|mermaid|json] [--out file] [--open]
docsync log [--limit n] [--verbose]
docsync list [--format text|json]
docsync show <unit> [--format text|json]    # nội dung source và nơi có bản sao
docsync insert <unit> <file>[:line] [--mode derived] [--comment //|#|--|/*]
docsync mark <unit> <file>:<start>-<end> [--source] [--mode derived]
docsync dupes [file...] [--min-lines n] [--min-chars n] [--format text|json]
```

Ngoài marker, `.docsync/config.json` khai báo được hai loại unit: `"command"` (source là output của một lệnh, xem [Unit sinh từ lệnh](#unit-sinh-từ-lệnh)) và `"value"` (một giá trị nằm trong nhiều câu và nhiều file, xem [Unit giá trị](#unit-giá-trị)).
<!-- /docsync -->

## Visualize quan hệ giữa các tài liệu

`docsync graph --open` tạo `.docsync/graph.html`. Đây là một trang tự chứa, không cần mạng:

- Node chữ nhật là file, node bo tròn màu đậm là unit. Cạnh đậm nối tới source, cạnh mảnh là bản exact, cạnh nét đứt là bản derived.
- Màu thể hiện trạng thái: cam là STALE, tím là DIVERGED, đỏ là CONFLICT hoặc lỗi.
- Click vào một node để xem các liên kết, số dòng, lý do lệch và nội dung source. Có thể lọc theo tên, bật "Out of sync only", kéo thả node, zoom và pan.
- **Mũi tên** (nút "Arrows"):
  - `copy → source` (mặc định): mũi tên chỉ tới thứ mà nó phụ thuộc, tức bản sao → unit → file source. Đi theo mũi tên là tới được nơi sở hữu nội dung gốc.
  - `source → copy`: mũi tên đi theo chiều lan truyền nội dung, từ source qua unit tới mọi bản sao cần cập nhật.
- **Tự sắp xếp** (nút "Arrange"):
  - `Layered`: chia ba cột Sources | Units | Copies, các node được sắp thứ tự để giảm số cạnh cắt nhau.
  - `Force`: gom các file có chung nhiều unit lại gần nhau.

  Bấm lại một nút bất kỳ lúc nào để xếp lại tự động, kể cả sau khi đã kéo thả. Trang nhớ lựa chọn gần nhất của bạn.
- Chọn sẵn từ dòng lệnh: `docsync graph --arrows depends|flow --layout layered|force`.

`docsync graph --format mermaid` cho ra sơ đồ Mermaid để dán vào README hoặc PR, cũng dùng `--arrows` (mặc định `depends`). `--format json` dành cho công cụ khác đọc.

## Gắn vào quy trình

- Pre-commit: `docsync hook install`. Ở mức `balanced` và `auto`, hook tự sửa rồi `git add` các file vừa sửa. Ở mức `strict`, hook chặn commit cho tới khi bạn chạy `docsync sync --yes`.
  Lưu ý: hook đọc working tree nên sẽ stage cả những thay đổi chưa stage trong các file nó sửa.
- GitHub Actions:
  ```yaml
  - run: npm ci && npx docsync check --format github --trust strict
  ```

## Phát triển

```sh
npm install
npm test
```

Trên Windows, `npm test` cần Node 22 trở lên, vì `cmd.exe` không tự mở rộng `*.test.js` mà phải để Node làm việc đó. CI ([.github/workflows/test.yml](.github/workflows/test.yml)) chạy test trên Ubuntu (Node 20, 22), Windows và macOS (Node 22).

Repo này dùng chính docsync cho tài liệu của mình. Có hai unit:

- `build-install`: các lệnh build và cài đặt, dùng chung cho phần Ubuntu và phần macOS.
- `cli-help`: source là output của [scripts/help.mjs](scripts/help.mjs), tức `docsync help`. Mục [Lệnh](#lệnh) là bản tiếng Việt của unit này (`mode=derived`). Script tự build lại `dist/` khi có file trong `src/` mới hơn bản build, nên không bao giờ so tài liệu với HELP cũ.

Sau khi clone, bật kiểm tra trên máy của bạn:

```sh
npm install && npm run build
node dist/src/cli.js commands     # đọc lệnh trước khi duyệt
node dist/src/cli.js commands allow
node dist/src/cli.js hook install
```

Từ đó, sửa HELP mà không sửa mục "Lệnh" thì commit bị chặn. Khi đó, viết lại mục "Lệnh" cho khớp rồi chạy `docsync accept cli-help README.md`. CI cũng chạy `docsync check --trust strict` sau khi test.
