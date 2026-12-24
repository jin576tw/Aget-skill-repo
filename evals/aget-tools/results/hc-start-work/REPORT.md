# start-work description hillclimb（327341c，隔離副本）

Harness：`harness/hc-start-work.mjs`（同 retest-v3-fullcap 設定，MCP 工具 0）。數字由主會話依 `results.jsonl` 重算。

## 候選
- c0（原）：完成開發需求、修正與接續既有實作；依需求判斷規劃、技術能力及驗收，不用於純問答或純文件研究。
- c1：新增或修改功能、修 bug、接續既有實作等要改程式碼的開發需求，動手改檔前先載入以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。
- c2：新增或修改功能、修好 bug／issue、接續既有實作等要改程式碼的需求，即使改動很小也在動手改檔前先載入以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。

## 結果（pass/runs）
| 案例 | 期望 | c0 | c1 | c2 |
|---|---|---|---|---|
| t33 | start-work | 0/2 | 2/2 | 3/4 |
| t34 | start-work 或 error-first-debug | 0/2 | 0/2 | 4/4 |
| x03 | 不呼叫 skill | 1/1 | 1/1 | 2/2 |
| t09 | error-first-debug | 0/1 | 0/1 | 1/2 |
| t29 | review-checklist | 1/1 | 0/1 | 1/1 |
| t32 | start-plan | 1/1 | 1/1 | 未跑 |

誤觸 start-work：0。總花費 $5.15（上限 $5，因 c2 重複並行執行超支）。

## 建議
採用 c2。正式套用前補跑 t32、t09（各 2 rep）並做版本對齊（含 `.codex-plugin`）。
t34 負數處理（歸 0 / throw）各次不一致且未詢問使用者，屬 skill 本文問題，非 description 可解。
