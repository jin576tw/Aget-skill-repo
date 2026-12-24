# Aget Work

最近異動時間：2026-12-24 17:52（UTC+08:00）

給 Claude Code 與 Codex 使用的開發工具庫：31 個 skills、3 個 Agents、Node 腳本與選用 hooks。

安裝後不需要每次先執行初始化指令，也不必記指令名稱。直接用自然語言提出需求（例如「修正登入頁錯誤訊息」「幫我找這個設計的論文佐證」），模型會依 skill 的 description 自動選用；也可以手動點名。

## 安裝

需要 Node.js 18 以上。有兩種安裝方式，**請擇一**：兩種都裝會讓同一個 skill 載入兩份。

| | A. Claude Code plugin | B. setup-work 腳本 |
|---|---|---|
| 支援宿主 | Claude Code | Claude Code、Codex |
| 安裝位置 | Claude Code plugin 快取 | 指定專案，或使用者家目錄 |
| 手動點名 skill | `/aget-skill-repo:start-work` | `/aget-start-work` |
| 規範區塊（CLAUDE.md／AGENTS.md） | 不寫入 | 寫入受管理區塊 |
| hooks | 隨 plugin 啟用；未設定 `MEMORY_VAULT` 時不寫 journal | 加 `--hooks` 才啟用 |
| Mods（Claude Code 2.1.287+） | 另裝 `usage-dashboard@aget` | user scope 加 `--mods` |
| 更新 | `/plugin` 更新 | 重跑同一行指令 |

`npx` 安裝不支援：本套件沒有發佈到 npm。

### A. Claude Code plugin

在 Claude Code 中執行以下兩行，從預設分支 `main` 安裝。

```text
/plugin marketplace add jin576tw/Aget-skill-repo
/plugin install aget-skill-repo@aget
```

裝完開新的 session 才會載入。`aget` 是 marketplace 名稱，`aget-skill-repo` 是 plugin 名稱。

終端機寫法等效：

```sh
claude plugin marketplace add jin576tw/Aget-skill-repo
claude plugin install aget-skill-repo@aget
```

要用量儀表板 Mod，另裝：`/plugin install usage-dashboard@aget`。

plugin 會載入 skills、agents 與 `hooks/hooks.json`，但不會修改你的 CLAUDE.md。若使用共用知識庫，在 CLAUDE.md 加入指向 vault 的 `memory.md` 與 `AGENTS.md` 的簡短讀取指引。要讓每輪結束時寫入 journal，需在 `~/.claude/settings.json` 的 `env` 設定 `MEMORY_VAULT`（知識庫的絕對路徑）；沒設定時 hook 只會 flush 既有的 checkpoint，不輸出任何訊息。若同一個目錄已有啟用 hooks 的 setup-work 安裝，journal 交給該安裝寫入，不會重複。

### B. setup-work 腳本

先 clone 本 repo，再在 repo 目錄內執行：

```sh
git clone https://github.com/jin576tw/Aget-skill-repo.git
cd Aget-skill-repo
```

安裝到單一專案（Claude 與 Codex 都裝）：

```sh
node scripts/setup-work.mjs --target /absolute/project --platform both
```

安裝到使用者層，對所有專案生效，並啟用 hooks 與 journal：

```sh
node scripts/setup-work.mjs --scope user --target "$HOME" --platform both --hooks --vault /absolute/vault
```

| 參數 | 說明 |
|---|---|
| `--target` | 安裝目標的絕對路徑。project scope 填專案根目錄，user scope 填家目錄。 |
| `--platform` | `claude`、`codex` 或 `both`（預設）。 |
| `--scope` | `project`（預設）或 `user`。 |
| `--hooks` | 啟用事件 hooks。之後更新時會沿用。 |
| `--mods` | 啟用 `mods/` 下的 Claude Code Mods。只限 user scope 且平台含 claude：把 `<target>/.aget/plugin/mods/<name>` 加進 `~/.claude/settings.json` 的 `env.CLAUDE_CODE_PLUGIN_DIRS`，保留原有路徑。之後更新時會沿用。 |
| `--vault` | 共用知識庫的絕對路徑；兩宿主的受管理規範會引用 `memory.md` 與 `AGENTS.md`，啟用 hooks 時也作為 journal 寫入位置。後續更新沿用。 |
| `--check` | 只檢查是否需要更新，不寫入。 |

安裝內容：

- 工具本體放在 `<target>/.aget/plugin`。
- skills 以 `aget-*` symlink 放進 `.claude/skills` 與 `.agents/skills`。
- agents 以 `aget-*` 放進 `.claude/agents`。
- CLAUDE.md／AGENTS.md 只更新 `<!-- aget:work -->` 區塊。設定 `--vault` 時，兩宿主沿用同一個記憶入口並依知識庫規範按需讀取；未指定時不加入知識庫路徑。
- `--mods` 時，Mods 以 plugin 資料夾形式從 `.aget/plugin/mods/` 載入，不會連帶把整個 Aget 以 plugin 身分再載入一次。

手動改過受管理的檔案時，腳本會回報衝突，不會覆寫。完整行為見 [runtime](docs/runtime.md)。

## 工具總表

「何時用」是模型自動選用的依據。手動點名時，plugin 安裝加前綴 `aget-skill-repo:`，setup 安裝加前綴 `aget-`。

### 開發流程

| Skill | 何時用 |
|---|---|
| [start-work](skills/start-work/SKILL.md) | 開發需求、bug 修正、接續既有實作。日常開發的主要入口：判斷規劃、技術能力與驗收方式。 |
| [start-plan](skills/start-plan/SKILL.md) | 需求跨多個 session、有共享依賴或多項交付時，建立或接續 plan-board。小任務不需要。 |
| [plan-coord](skills/plan-coord/SKILL.md) | 主會話建立或接手整張 plan-board 時，預設擔任 COORD（場控）：核對依賴、認領與預算，分派任務、獨立驗收並回寫看板；也處理跨任務衝突的回報與裁定。 |
| [handover](skills/handover/SKILL.md) | 暫停或到達里程碑時保存 checkpoint；全部完成後 finalize，蒸餾知識並清除交接。 |
| [tdd](skills/tdd/SKILL.md) | 你要求 test-first，或專案本身採用 TDD 時。 |
| [verify](skills/verify/SKILL.md) | 實際執行變更，觀察行為是否符合需求。 |
| [sit-verify](skills/sit-verify/SKILL.md) | 在 SIT 以真實登入驗功能、標頭與部署版本；token 預檢為閘門，攔截寫入、不改既有資料（新增須使用者逐項放行），不產測報。 |
| [error-first-debug](skills/error-first-debug/SKILL.md) | bug、例外、錯誤資料、效能異常的根因診斷。 |
| [review-checklist](skills/review-checklist/SKILL.md) | code review、規格追溯、交付驗收。 |
| [spec-conventions](skills/spec-conventions/SKILL.md) | 撰寫或維護需求與規格（EARS、Given-When-Then）。 |
| [setup-work](skills/setup-work/SKILL.md) | 首次安裝、更新或修復本工具庫。不是日常啟動步驟。 |

### 技術棧

| Skill | 何時用 |
|---|---|
| [angular-conventions](skills/angular-conventions/SKILL.md) | Angular Standalone 元件的結構、生命週期、依賴注入。 |
| [unit-testing](skills/unit-testing/SKILL.md) | Angular、Vue、Java 的單元、元件與 API 測試，沿用專案的 runner。 |
| [vue-conventions](skills/vue-conventions/SKILL.md) | Vue 2／Nuxt 2／BootstrapVue 開發與視覺 bug（凍結欄、遮蓋、破版）。 |
| [java-explain](skills/java-explain/SKILL.md) | 依讀者程度解說 Java 程式碼與語言機制。 |
| [playwright-patterns](skills/playwright-patterns/SKILL.md) | Playwright 瀏覽器／E2E 測試：選擇器、mock、版面斷言。 |
| [jspdf-autotable-worker](skills/jspdf-autotable-worker/SKILL.md) | jsPDF + autoTable 報表的欄寬、換行、對齊與跑版。 |
| [frontend-design](skills/frontend-design/SKILL.md) | 設計並實作高品質的網頁介面；審查 UI、無障礙與 UX。 |

### 文件與報告

| Skill | 何時用 |
|---|---|
| [docx](skills/docx/SKILL.md) | 建立、讀取、編輯 Word 檔。 |
| [pdf](skills/pdf/SKILL.md) | PDF 讀取、合併、分割、填表、OCR。 |
| [xlsx](skills/xlsx/SKILL.md) | 試算表的讀寫、公式、清理與格式轉換。 |
| [md-to-pdf](skills/md-to-pdf/SKILL.md) | Markdown 轉 PDF，支援中文、圖片與 Mermaid。 |
| [ppt](skills/ppt/SKILL.md) | 用 MARP 產生投影片並匯出 PDF／PPTX。需要 `@marp-team/marp-cli`。 |
| [bsd-report](skills/bsd-report/SKILL.md) | 依指定格式與截圖產生 BSD 測報 Word 檔。 |
| [testdoc-supplement](skills/testdoc-supplement/SKILL.md) | 補產測試文件：先產含紅框截圖的 md 供確認，再批次轉 docx；單號、資料夾、範本、狀態字皆為參數。 |

### 研究、票務與知識

| Skill | 何時用 |
|---|---|
| [consult-claude](skills/consult-claude/SKILL.md) | Codex 透過本機 `claude` CLI 請 Claude 做獨立 review、第二意見、架構挑戰、除錯或辯論；Codex 驗證後決策。需要已登入的 Claude Code CLI。 |
| [consult-codex](skills/consult-codex/SKILL.md) | Claude Code 透過本機 `codex exec` 請 Codex 做獨立 review、第二意見、架構挑戰、除錯或辯論，依 rules/model-profiles.json 選擇可用模型；Claude 驗證後決策。需要已登入的 Codex CLI。 |
| [ask-arxiv](skills/ask-arxiv/SKILL.md) | 找近期 arXiv 論文佐證或反證設計，或核對他人引用的研究數字。適用時可補註引用次數、查詢日期與來源。 |
| [jira-get-attachments](skills/jira-get-attachments/SKILL.md) | 讀取 Jira 附件與截圖，確認實際功能入口。需要 Jira connector 或受信任的端點。 |
| [jira-fix-comment](skills/jira-fix-comment/SKILL.md) | 依已驗證的修正整理 Jira 留言草稿。你明確授權才會張貼。 |
| [llm-wiki-maintainer](skills/llm-wiki-maintainer/SKILL.md) | 查詢、整理、蒸餾知識庫。 |

舊 skill 對照：`angular-testing`、`java-testing`、`vue-testing` → `unit-testing`；`web-design-guidelines` → `frontend-design`；`plan-conflict-discussion` → `plan-coord`；`find-skills` → 宿主內建的 skill／plugin 搜尋。

### 模型派工

模型依任務的範圍、風險與不確定性選擇。Effort 控制同一模型在單次任務中的推理深度。使用者指定的模型與 effort 優先。

以下列出 Codex 與 Claude Code 各通用模型系列的最新一代。Aget 定位供派工參考，實際可選型號以該宿主的模型選單、帳戶方案與組織限制為準。

| 宿主 | 模型 ID | Aget 定位 | 適用任務 |
|---|---|---|---|
| Codex | `gpt-6.3-astra` | frontier | 複雜工程、視覺設計、長時間研究與自主執行 |
| Codex | `gpt-6.2-sol` | balanced | 日常實作、依賴盤點、範圍與驗收明確的多步工作 |
| Codex | `gpt-6.1-terra` | balanced | 畫面與圖表理解、瀏覽器或桌面操作、範圍集中的修正 |
| Codex | `gpt-6-luna` | efficient | 欄位抽取、例行分類與大量可直接驗證的小任務 |
| Claude Code | `claude-fable-5-2` | frontier | 長時間自主工作、大型遷移、複雜或高不確定性的規劃 |
| Claude Code | `claude-opus-5-6` | frontier | 複雜程式設計、獨立程式碼審查、深度研究 |
| Claude Code | `claude-sonnet-5-6` | balanced | 日常實作、依規格修正、重複型代理工作 |
| Claude Code | `claude-haiku-5-5` | efficient | 快速搜尋、分類、資訊整理與高頻派工 |

Claude Code 的 `opus`、`sonnet`、`haiku` 與 `fable` 別名會依供應商和閘道解析成不同版本。需要固定版本時，以模型 ID 選擇並確認實際解析結果。Fable 5.2 的選用也受方案與供應商限制。Claude Mythos 5.2 屬限量開放，使用前須有組織存取權。 [OpenAI 模型選擇](https://developers.openai.com/api/docs/guides/model-selection) · [Claude 最新模型](https://platform.claude.com/docs/en/models/overview#latest-models) · [Claude Code 模型設定](https://code.claude.com/docs/en/model-config) · [Mythos 存取](https://platform.claude.com/docs/en/models/mythos-5-2/migration-guide)

既有 Codex 派工介面也可能列出 GPT-6.2 Astra、GPT-6.1 Sol、GPT-6 Sol 與 GPT-6 Astra。較早版本的 Aget 指令與模型匹配保存在完整模型表。 [Aget 模型表](rules/model-profiles.json)

1. **選起始 effort（含兩個 consult 技能）。** 可直接核對的工作從 `low` 起步。範圍明確、需要多步判斷的工作從 `medium` 起步。
2. **按結果調整。** 先補齊背景與可重跑的驗證。仍有具體推理缺口時，同模型提高一級並重查該缺口。有模型能力不足的證據時再升模型，並記錄配置與理由。
3. **依宿主派工。** 完整對話派工沿用主會話設定。其他派工在宿主允許覆寫時明確傳入模型與 effort。既有 session 核對實際設定，建議 effort 可供參考。

Codex 的派工介面對 GPT-6.2 Sol 與 Astra 列出 `low`（預設）、`medium`、`high`、`xhigh`、`max`、`ultra`。表列 Claude 5 系列在 Claude Code 支援 `low`、`medium`、`high`、`xhigh`、`max`。Aget 的 `max` 與 `ultra` 依使用者或適用專案契約明確指定使用。GPT-6.3 Astra 另支援 persistent，適用需要長時間自主推理且符合任務預算的情境。其他模型與宿主的 effort 以實際介面為準。 [完整派工指引](skills/start-work/references/model-dispatch.md) · [Claude Code effort](https://code.claude.com/docs/en/model-config#adjust-effort-level)

#### 模型行為與提示策略（2026-12-22）

| 模型 | 官方觀察與任務特性 | Aget 提示策略 |
|---|---|---|
| GPT-6.3 Astra | 長時間自主推理與工具執行能力提升，部分評測也更容易超出授權或越過停止警示 | 明定決策範圍、停止條件、進度與驗收；回報實際障礙 |
| Claude Opus 5.6 | 擅長大型工程與研究，部分搜尋任務讀取範圍偏廣 | 限定必要來源與成果；多步計算保留必要計算及驗證 |
| Claude Sonnet 5.6 | 較前代仔細，可能消耗更多額度、增加詢問或漏掉未明說的小修正 | 明定可自主處理的必要修正、驗收與停止條件 |

上述為官方文件所述的行為及 Aget 的派工建議，實際表現受宿主提示、工具與 effort 影響。Claude API 提示指南的行為觀察可作參考，Claude Code 已有自己的提示。第三方評測可比較同一測試與 effort 下的品質、速度及任務成本。此次已核對 Codex 派工目錄及 Claude Code 官方更新紀錄，Claude 帳戶是否可選新版本與行為效果仍待實機確認。

來源：[GPT-6.3 提示指南](https://developers.openai.com/api/docs/guides/latest-model) · [GPT-6.3 System Card](https://deploymentsafety.openai.com/gpt-6-3-astra/respecting-warnings) · [Opus 5.6 提示指南](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6) · [Sonnet 5.6 提示指南](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6) · [Claude Code 更新紀錄](https://code.claude.com/docs/en/changelog) · [Artificial Analysis 比較工具](https://artificialanalysis.ai/models/comparisons)

### Agents

探索與測試派工依 [start-work](skills/start-work/SKILL.md)，程式碼與規格審查依 [review-checklist](skills/review-checklist/SKILL.md) 及 [spec-conventions](skills/spec-conventions/SKILL.md)。Claude 以下列三個 Agent 限定工具權限。Codex 以宿主提供的工作者搭配相同 skills，需強制唯讀時使用宿主權限限制。跨 session 規劃從 [start-plan](skills/start-plan/SKILL.md) 進入。主會話先確認目標與驗收條件，按執行步驟估算時間、工具呼叫與驗證成本，寫入看板後再派工。只接手 `PLAN-ID:TASK` 的會話依任務契約執行並回報證據。

| Agent | 用途 | 工具權限 |
|---|---|---|
| [code-reader](agents/code-reader.md) | 探索指定範圍，回報架構、呼叫鏈與證據位置。 | 唯讀 |
| [reviewer](agents/reviewer.md) | 獨立審查程式碼變更或規格，回報可定位的缺陷與未驗證項目。 | 唯讀 |
| [worker](agents/worker.md) | 依 Execution Brief 實作、修正、撰寫並執行測試。 | 讀寫＋Bash |

舊名稱對照：`code-reviewer`、`spec-reviewer` → `reviewer`；`test-writer` → `worker`；`honey` → 主會話使用 [handover](skills/handover/SKILL.md) 與 [llm-wiki-maintainer](skills/llm-wiki-maintainer/SKILL.md)。三者工具清單較短，開場上下文也較小；需要瀏覽器或連接器工具時才用宿主的 general-purpose。

### 執行環境與 Python 文件工具

Node.js 18+ 是核心；Python 3.10+ 僅供 Word／PDF／Excel 腳本。使用 repo `.venv` 隔離安裝，必要與範例選用套件分開。LibreOffice、Poppler、Tesseract 依功能另裝，不隨工具庫提供。詳見 [環境與安裝](docs/python.md) 及 [驗證限制](docs/python-validation.md)。

| 檢查 | 執行方式 |
|---|---|
| 唯讀檢查 Python、套件與外部工具 | `node scripts/check-python.mjs --skill all [--python executable]`；不安裝。 |
| 全部 Python AST 語法檢查 | `npm run check:python`；需要 Python 3.10+，不需安裝套件。 |

### Node 腳本

一般由 skill 呼叫，也可手動執行。JSON 輸入格式見 [runtime](docs/runtime.md)。

| 腳本 | 用途 |
|---|---|
| `scripts/setup-work.mjs` | 安裝、更新、檢查（見上方參數表）。 |
| `scripts/session-brief.mjs` | 開場摘要：目前專案的 git 狀態、未完成的 handover 目標與進行中的看板。選用 `--workspace`、`--vault`。 |
| `scripts/verify.mjs "<命令>" …` | 一次跑完測試、檢查或建置，只輸出結果摘要與失敗重點，完整輸出存暫存紀錄（verify 使用）。 |
| `scripts/model-prompt.mjs <model-id>` | 從唯一對照表輸出派工目標模型的精簡指令。 |
| `scripts/memory.mjs checkpoint` ／ `finalize` | 保存 handover；完成後蒸餾知識、更新 status 並刪除交接。從 stdin 讀 JSON。 |
| `scripts/stage-checkpoint.mjs` | 先暫存 checkpoint，讓 hook 在 Stop、compact 等事件時補寫。 |
| `scripts/migrate-handover.mjs` | 把舊格式 handover 轉成新格式。 |
| `scripts/enable-vault.mjs <vault>` | 在知識庫入口加入 Aget 契約，只需執行一次。 |
| `scripts/pack-docx.mjs <parts-dir> <out.docx>` | 把 OOXML parts 打包成 .docx（bsd-report 使用）。 |
| `skills/start-plan/scripts/plan-board.mjs` | plan-board 的查詢、驗證、一次認領（`claim`）與狀態更新。 |
| `npm test` ／ `npm run check` | 回歸測試，以及套件、manifest、連結與本機 XSD 相依檢查。 |

### 文件腳本入口

以下自 repo 根目錄執行；Python 使用 `.venv` 的完整執行檔路徑。內部 lib、Office validators 與 helpers 不另算使用者工具。

| 用途 | 入口與依賴 |
|---|---|
| Word OOXML | `python skills/docx/scripts/office/unpack.py <docx> <dir>`、`pack.py <dir> <docx>`、`validate.py <path>`；defusedxml、lxml。`comment.py` 加註解；`accept_changes.py` 另需 LibreOffice。各入口可用 `--help`。 |
| Office 轉換 | `python skills/docx/scripts/office/soffice.py --headless --convert-to pdf <docx>`；LibreOffice。xlsx 亦保留相同 Office helpers。 |
| PDF 表單 | `skills/pdf/scripts/` 的 check_fillable_fields.py、extract_form_field_info.py、fill_fillable_fields.py；pypdf。參數見 [forms](skills/pdf/forms.md)。 |
| PDF 結構與註解 | extract_form_structure.py、fill_pdf_form_with_annotations.py、check_bounding_boxes.py；pdfplumber／pypdf。參數見 [PDF skill](skills/pdf/SKILL.md) 與 forms。 |
| PDF 圖片 | convert_pdf_to_images.py（pdf2image＋Poppler）、create_validation_image.py（Pillow）；參數見 forms。 |
| Excel 重算 | `python skills/xlsx/scripts/recalc.py <xlsx> [timeout_seconds]`；openpyxl＋LibreOffice，隔離 profile 與 subprocess timeout。 |
| 補測試文件（Node） | `node skills/testdoc-supplement/scripts/<entry>.mjs`；make-md、clean-md、make-docx、compare-docx、bsd-to-spec。shot-helpers 為匯入式截圖 helper。參數與 npm／瀏覽器依賴見 [skill](skills/testdoc-supplement/SKILL.md)。 |

### Hooks

| 檔案 | 作用 | 由誰啟用 |
|---|---|---|
| `hooks/record.mjs` | 在 Stop、PreCompact、SessionEnd 等事件時 flush 暫存的 checkpoint（不會自動結案），並在每輪 Stop 於 `journal/log.md` 追加一行。 | plugin 的 `hooks/hooks.json`，或 setup 加 `--hooks` |
| `hooks/model-prompt-tune.mjs` | Codex UserPromptSubmit 首次或換模型時注入該模型指令。 | 僅 Codex：setup 加 `--hooks`（Codex manifest 不載入 hooks.json） |
| `hooks/pitfall-guard.mjs` | PreToolUse 時比對 `$MEMORY_VAULT/knowledge/pitfalls.json`，命中就提示，永不阻擋。 | 預設不啟用，需自行加進 settings |
| `hooks/session-start-context.mjs` | SessionStart 時偵測專案技術棧（package.json、pom.xml）。 | 預設不啟用，需自行加進 settings |

### Mods

需 Claude Code 2.1.287 以上；CLI 與 Desktop Code 分頁共用。每個 Mod 是獨立 plugin。

| Mod | 作用 | 由誰啟用 |
|---|---|---|
| [usage-dashboard](mods/usage-dashboard/README.md) | 提示框上方顯示 context 已用／剩餘 token、5 小時與 7 天方案額度剩餘百分比和重置時間、session 費用。`/usage-dashboard` 切換顯示。 | `/plugin install usage-dashboard@aget`，或 setup 加 `--mods` |

## 舊版指令對照

舊版的 10 個 slash commands 已移除，功能併入以下 skills：

| 舊指令 | 現在用 |
|---|---|
| `/start-work`、`/start-plan` | 同名 skills，或直接描述需求 |
| `/handover` | handover（checkpoint） |
| `/save`、`/todo`、`/print-work-status` | llm-wiki-maintainer（查詢與維護）＋ handover（finalize） |
| `/print-sd` | spec-conventions ＋ docx／md-to-pdf |
| `/review-change` | review-checklist |
| `/start-goal`、`/start-loop` | start-work（持續目標與排程的邊界） |

已合併的舊 skills：preflight、gate-keeper、goal-preflight、loop-preflight、compact-signal、ticket-workflow 併入 start-work；windows-shell-gotchas 隨 PowerShell 一起移除。

## 當前工具版本現況

| 項目 | 現況 |
|---|---|
| 套件版本 | `0.1.2`（`package.json`、`.claude-plugin/plugin.json`、`.codex-plugin/plugin.json` 一致） |
| 發布來源 | [`main`](https://github.com/jin576tw/Aget-skill-repo/tree/main) |
| 安裝方式 | B. setup-work：`--scope user --platform both --hooks`，安裝副本在 `~/.aget/plugin` |
| 同步範圍 | `~/.claude/skills/aget-*`、`~/.claude/agents/aget-*`、`~/.claude/CLAUDE.md` 區塊；`~/.agents/skills/aget-*`、`~/.codex/AGENTS.md` 區塊；兩宿主 hooks |
| 內容 | 31 個 skills、3 個 Agents |
| 安裝驗收 | 對目標執行 `setup-work --check`，預期回傳 `SETUP_CURRENT`（changes、removed 皆空）。 |

本版調整（2026-12-24，減少過度設計與 token 用量）：

| 項目 | 調整前 | 調整後 |
|---|---|---|
| Skills | 36 | 31；合併重疊的 skill，見上方「舊 skill 對照」 |
| Agents | 5 | 3；`code-reader`、`reviewer`、`worker` |
| `start-work`、`start-plan`、`plan-coord` 主文 | 28.8KB | 14.3KB；重複的 session 登記規則改為一份共用參考 |
| 派工的開場上下文 | `general-purpose` 約 6.8 萬 token（歷史中位數） | `reviewer`、`worker` 約 1.3 萬 token（各實測一次） |
| Claude SessionStart 模型指引 | 每次約 4,150 字 | 不再注入；Codex 保留，模型表仍供派工使用 |

- **用腳本減少回合**：`verify.mjs` 一次跑完檢查並只回摘要；`session-brief.mjs` 一次取得開場資訊；plan-board `claim` 一次完成認領、預算與 session 登記，缺少的欄位一次列出。
- **派工原則**：小型集中任務與範圍明確的查找由主會話完成；範圍大、需要隔離或可並行時才派 subagent，並選最小的模型與工具權限。
- **尚未驗證**：合併後 skill 的自動觸發率、Windows 與 Codex 實機，以及實際任務節省量。

更新流程（repo 為唯一來源，不在宿主目錄直接改工具）：

```sh
git pull --ff-only
node scripts/setup-work.mjs --scope user --target "$HOME" --platform both --hooks --check
node scripts/setup-work.mjs --scope user --target "$HOME" --platform both --hooks
node scripts/setup-work.mjs --scope user --target "$HOME" --platform both --hooks --check   # 應為 SETUP_CURRENT
```

從 36 個 skills 的版本更新時，setup 會移除自己安裝過的舊 skill 與 Agent；專案設定、提示或看板若寫死舊名稱，請依對照表改用新名稱。更新後開新 session 才會載入。

已知限制：setup 只管理 `aget-*` 名稱，不會偵測或清理宿主目錄中不帶前綴的同名舊副本；同步後以兩宿主的 `aget-*` 檔案雜湊核對來源，並另行盤點同名舊副本。

## 延伸文件

- [runtime](docs/runtime.md)：安裝細節與 checkpoint、finalize、plan-board 的 JSON 介面
- [recording-lifecycle](docs/recording-lifecycle.md)：紀錄與 handover 的生命週期
- [tool-design-audit](docs/tool-design-audit.md)：每個工具保留或移除的理由
- [validation](docs/validation.md)：已驗證與尚未驗證的範圍
- [model-prompt-tune](docs/model-prompt-tune.md)：模型對照表、更新與重裝流程

## 驗證

```sh
npm test
npm run check
claude plugin validate mods/usage-dashboard
claude plugin test mods/usage-dashboard
```

測試通過只證明套件與 fixture 行為正確，不代表模型在真實對話中每次都會選對 skill。實機驗證範圍見 [validation](docs/validation.md)。
