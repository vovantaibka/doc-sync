# docsync

Giữ cho cùng một nội dung tài liệu nằm ở nhiều nơi (Markdown và code comment) luôn đồng nhất. Bạn chọn mức độ tự động: từ kiểm soát chặt (mọi thay đổi phải duyệt) tới tin tưởng hoàn toàn (công cụ tự xử lý).

## Cài đặt

Cần Node.js 20 trở lên. Cài CLI một lần cho cả máy, sau đó bật cho từng dự án (giống `codegraph init`):

```sh
git clone https://github.com/vovantaibka/doc-sync.git && cd doc-sync
npm install && npm pack           # build và đóng gói -> docsync-0.1.0.tgz
npm install -g ./docsync-0.1.0.tgz

cd <dự án>
docsync init --hook --agents      # thêm --trust strict|balanced|auto nếu cần
```

`init` tạo `.docsync/config.json` và `.docsync/.gitignore`. Cờ `--hook` cài git pre-commit hook. Cờ `--agents` thêm vào `CLAUDE.md` (hoặc `AGENTS.md` nếu dự án đã có file này) một đoạn hướng dẫn cho AI agent: sửa ở bản source, không sửa bản sao, và chạy `docsync check` trước khi xong việc. Chạy lại `docsync agents` để cập nhật đoạn này.

Giống codegraph, mọi lệnh đều chạy được từ thư mục con: docsync tìm thư mục gần nhất phía trên có `.docsync/`, nếu không có thì dùng thư mục gốc của git.

Nếu muốn cả team và CI dùng cùng một phiên bản, cài tarball vào từng dự án bằng `npm install -D <đường dẫn tới docsync-x.y.z.tgz>` rồi gọi `npx docsync`. Chưa hỗ trợ `npm install github:vovantaibka/doc-sync`: repo không chứa bản build `dist/`, và npm 11 không build được git dependency này. Hook tự dùng bản cài global nếu có, nếu không thì gọi `npx`.

Gỡ cài đặt: `npm uninstall -g docsync`, và trong từng dự án chạy `docsync hook uninstall`.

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

## Lệnh

```sh
docsync init [--trust strict|balanced|auto]
docsync check [--format text|json|github]   # exit 1 nếu còn lệch (dùng trong CI)
docsync sync [--dry-run] [--yes] [--force]  # sửa những gì mức trust cho phép; --yes duyệt unit strict
docsync accept <unit> [file#n]              # xác nhận bản derived đã được sửa theo source
docsync promote <unit> <file>               # lấy một bản sao làm source mới rồi sync
docsync watch                               # tự sync mỗi khi lưu file
docsync hook install                        # git pre-commit: sync, stage các bản đã sửa, chặn commit nếu còn lệch
docsync rewriter [allow|revoke]             # xem, duyệt hoặc thu hồi lệnh rewriter trên máy này
docsync graph [--format html|mermaid|json] [--out file] [--open]
docsync log [--limit n] [--verbose]
docsync list
```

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
