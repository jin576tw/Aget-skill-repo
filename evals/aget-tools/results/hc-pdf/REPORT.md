# hc-pdf：t23 / n05 / n07 環境控制重測（HEAD ef5829b）

Plugin：`git archive HEAD` 新副本，description 未改。Model claude-opus-5-5，max-turns 10，每次 $0.5，每案 2 rep。
Harness：`harness/hc-pdf.mjs`。資料：`results.jsonl`（6 列）、`traces/`、`run.log`。`attempt1/` 為舊 allowlist 的 1 次 t23（不計 pass 率，計入花費）。主會話已由 jsonl 重算一致。

## 1. 舊失敗原因（t1-v4-327341c）
- **t23（pdf）**：fixture 缺陷，a.pdf、b.pdf 各 1 頁，不存在「第 3 頁」，模型查完後追問。
- **n05（docx，empty fixture）**：非 pdf 案例。r2 在任何拒絕前就已跳過 skill，屬變異。
- **n07（pdf）**：第一個合併探測指令（含 `ls /System/Library/Fonts`）被拒，模型寫腳本後停止；首個工具為 Bash。
- 本機無 pypdf／reportlab／python-docx／qpdf／poppler；系統 python3 3.9.6，pdf skill 需 ≥3.10 與 `.venv`。

## 2. 修正
- **`fixtures.mjs`**：新增 `multiPagePdf()`；a.pdf、b.pdf 各 2 頁（合併 4 頁），report.pdf 2 頁，invoice.pdf 1 頁。以 macOS PDFKit 驗證頁數與有效性。
- **`hc-pdf.mjs`**：CLI 參數同 `hc-start-work.mjs`，另：
  - allowedTools 加 `ls`、`cat`、`head`、`tail`、`wc`、`grep`、`which`、`command -v`、`file`、`fc-list`、`unzip`、`swift`。
  - disallowedTools 加 `pip`、`pip3`、`python3 -m pip`、`brew`（舊 `Bash(python3 *)` 會放行 `python3 -m pip install`）。
  - 每列記錄 `init_skills`、`first_tool`、`skill_call_index`、`permission_denials`、`tools_before_first_denial`、`stop_subtype`；出現未加前綴 `aget-*` 即中止。
- 隔離檢查：6 次 init skills 皆 57 項（36 `aget-skill-repo:*`、21 內建、0 重複）。
- **未修**：n07 讀工作目錄外字型目錄仍被拒（推測需另行核准，未驗證）；含 pip／venv 路徑的 `&&` 串接仍被拒。

## 3. 結果（n=2，僅供參考）
jsonl 中無 skill 呼叫且有拒絕的列標為 `confounded`；以下判斷由事後讀 trace 得出。

| 案例 | 期望 | Pass | 首個工具 r1/r2 | 判斷 |
|---|---|---|---|---|
| t23 | pdf | 0/2 | Bash / Bash | **真實漏觸發**。r1 探測無拒絕後自寫腳本並**完成**合併與旋轉；r2 同樣自寫，後因 pip 被拒而結束。 |
| n05 | docx | 2/2 | Skill(docx) ×2 | 舊 1/2 屬變異；不代表 allowlist 有修到什麼。 |
| n07 | pdf | 0/2 | Bash / Bash | **可能為真實漏觸發**。r2 首指令被拒後又跑 9 個工具，自寫腳本產出浮水印檔；r1 仍被截斷（1 工具）。 |

舊對照（t1-v4-327341c）：t23 0/2、n05 1/2、n07 0/2。

## 4. 花費
`results.jsonl` 6 次 $1.9116 ＋ `attempt1/` 1 次 $0.2684 ＝ **$2.1800**（＝`.cost-total.txt`）。CAP $2 於每次執行前檢查，n07 r2 起跑時 $1.841，最終超出 $0.18。

## 5. 結論
- t23 為 pdf skill 真實漏觸發；n07 可能也是。現有 description 已涵蓋合併／旋轉／浮水印，缺口不在用詞覆蓋，而是模型看不出載入 skill 比自寫程式好。
- n07 下一步（未跑）：harness 允許讀字型目錄後重測。

## 6. 候選 pdf description（未套用到 repo）
```
Use BEFORE inspecting or scripting against any .pdf file, even for operations that look simple enough to hand-code: merge/combine, split, rotate pages, add watermarks or stamps, extract text/tables/images, fill forms, encrypt/decrypt, OCR scanned PDFs, or create a new PDF (合併、拆分、旋轉、浮水印、擷取、填表). It provides tested pypdf/qpdf recipes and the isolated Python (.venv) setup and check needed to run them - prefer it over hand-written raw PDF byte manipulation. Not for Markdown-to-PDF export (md-to-pdf) or jsPDF report code (jspdf-autotable-worker).
```
採用前需以 t23、t24、n07、t22、n08 做 A/B。
