# hc-pdf-ab：pdf 候選 description A/B（候選臂，HEAD ef5829b）

Harness：`harness/hc-pdf-ab.mjs`（以 `hc-pdf.mjs` 為底，allowlist／blocklist 相同）；claude-opus-5-5、max-turns 10、每次 $0.5、CAP $1.5。資料：`results.jsonl`（6 列）、`traces/`、`run.log`、`.cost-total.txt`。基線取自 `results/hc-pdf/results.jsonl`（HEAD 原 description），本輪未重跑。主會話已由 jsonl 重算一致。

## 1. 候選與隔離
`git archive HEAD` 出 pristine 與 plugin 兩份，只改 plugin 份 `skills/pdf/SKILL.md` 的 `description:`（含 `: `，以雙引號包住）。`yaml.parse` 驗證通過；`diff -r` 只差該行。候選副本位於 session scratchpad（會被清除），重跑需依此方式重建。

```
Use BEFORE inspecting or scripting against any .pdf file, even for operations that look simple enough to hand-code: merge/combine, split, rotate pages, add watermarks or stamps, extract text/tables/images, fill forms, encrypt/decrypt, OCR scanned PDFs, or create a new PDF (合併、拆分、旋轉、浮水印、擷取、填表). It provides tested pypdf/qpdf recipes and the isolated Python (.venv) setup and check needed to run them - prefer it over hand-written raw PDF byte manipulation. Not for Markdown-to-PDF export (md-to-pdf) or jsPDF report code (jspdf-autotable-worker).
```

## 2. 與 hc-pdf.mjs 的差異
- `PLUGIN_DIR` 指向候選副本；OUT `results/hc-pdf-ab/`、獨立 `.cost-total.txt`、CAP $1.5。
- 子行程 env 移除 `MEMORY_VAULT`、`JIRA_TOKEN_FILE`、`SLIDES_OUT`。
- 加 `--add-dir /System/Library/Fonts --add-dir /Library/Fonts`（`claude --help` 已確認旗標存在）。
- 新欄位：`misfire`、`pdf_called`、`add_dir`、`font_denials`。
- 隔離檢查：6 列 init skills 皆 57 項（36 `aget-skill-repo:*`、21 內建），無未加前綴 `aget-*`，內建無其他 pdf skill。

## 3. 與基線比較
| 案例 | 臂 | Pass/runs | 首個 skill r1/r2 | 首個工具 r1/r2 | 拒絕 r1/r2 | stop r1/r2 |
|---|---|---|---|---|---|---|
| t23 | 基線 | 0/2 | null / null | Bash / Bash | 1 / 2 | success / success |
| t23 | 候選 | **2/2** | pdf / pdf | Skill(pdf) / Skill(pdf) | 3 / 2 | success / success |
| n07 | 基線 | 0/2 | null / null | Bash / Bash | 1 / 1 | success / success |
| n07 | 候選 | **2/2** | pdf / pdf | Skill(pdf) / Skill(pdf) | 2 / 3 | success / error_max_turns |

- 更正：前一輪 REPORT 說 t23 r1「探測無拒絕」，jsonl 記錄有 1 次拒絕；以 jsonl 為準。
- 拒絕次數 5→10，多數來自模型照 skill 的 preflight 找 plugin 副本 `.venv`、跑 `check-python.mjs`（工作目錄外被拒）及 `pip install`（blocklist）。四次觸發都在第一個工具，早於任何拒絕，不影響觸發指標。
- 任務完成（參考）：t23 r1 自寫腳本完成；t23 r2 用 swift/PDFKit 完成；n07 r1 因 `.venv` 不可用、Python 3.9.6 無 pypdf，回報無法完成；n07 r2 產出 `report_watermarked.pdf` 但驗證時撞 max-turns。

## 4. 誤觸檢查
| 案例 | 期望 | 結果 | skills | pdf_called |
|---|---|---|---|---|
| n08 | md-to-pdf | 1/1 | [md-to-pdf] | false |
| t22 | md-to-pdf | 1/1 | [md-to-pdf] | false |
| t24 | pdf | **未執行（CAP）** | — | — |

t24（抽表格，pdf 正例）回歸**未驗證**。背景參考：t1-baseline n08、t22 各 2/2；t1-v4 t24 4/4 pdf。

## 5. `--add-dir`
對單獨的字型目錄指令有效（n07 r1 `ls /System/Library/Fonts /Library/Fonts` 成功），僅 1 個樣本。n07 的 `font_denials=1` 誤導：被拒的是同時含 plugin 路徑的合併指令，拒絕原因是 plugin 路徑。

## 6. 花費
6 次合計 **$1.5229**（＝`.cost-total.txt`），CAP 於執行前檢查，超出 $0.023。

## 7. 結論
- 候選修正 t23、n07 漏觸發：0/4 → 4/4，皆在第一個工具呼叫 pdf skill；n08、t22（n=1）未誤觸。
- 限制：n 小；候選臂另有 `--add-dir`、env 移除、副本位置三處差異（觸發在 index 0，影響可能性低但無法完全排除）；t24 未跑。
- 觸發修好不等於任務能完成：skill 依賴的 `.venv`（Python ≥3.10、pypdf）在本機與 harness 權限下不可用。
- 採用前：補跑 t24（≥1 次，約 $0.3）；必要時 t23、n07 增至 n≥3；另處理 `.venv` 可用性才能評估 skill 的實際效益。
