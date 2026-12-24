# Aget runtime

Node.js >=18。核心使用內建模組，不需全域 npm 安裝；PowerShell 已移除。專業文件 skill 的 Python／PDF helper 是獨立格式能力，仍保留其授權與功能。

## 安裝、更新與檢查

在工具庫執行：

```sh
node scripts/setup-work.mjs --target /absolute/project --platform both
node scripts/setup-work.mjs --target /absolute/project --platform both --check
```

`--platform` 可為 claude、codex、both。明確需要事件備援時加 `--hooks`；以 `--vault /absolute/vault` 指定此安裝位置的共用 vault（記入 `.aget/installation.json`）；設定 vault 即在受管理規範引用其 `memory.md` 與 `AGENTS.md`，無需啟用 hooks。啟用 hooks 時亦為每輪 journal 的寫入位置；後續更新沿用啟用狀態與 vault。工作專案需寫入其他 vault 時，在該專案以 project scope 另行安裝並指定自己的 `--vault`。預設安裝範圍是指定專案；user scope 使用 `--scope user --target /absolute/user-home`，規範放到 .claude/CLAUDE.md 及 .codex/AGENTS.md，既有 Node 不合要求時先使用環境受信任的安裝方式，不自建 runtime 管理器。工具放在目標 `.aget/plugin`，skills 由 `.agents/skills/aget-*` 與 `.claude/skills/aget-*` 發現；CLAUDE.md／AGENTS.md 只更新受管理區塊。原生 plugin 安裝與 setup 的 skills 發現二擇一，避免重複安裝同一能力。

手動修改的受管理檔案或規範區塊報衝突；區塊外內容與其他 hooks 保留。缺少的受管理檔案可修復，新版移除的檔案僅按安裝清單與 hash 移除，並清除因此變空的 `.aget/plugin` 子目錄；目錄內仍有其他檔案（如 `.DS_Store`）時保留。首次安裝不會自動刪除先前無清單的全域副本；需先核對來源及差異。設定及 hook 信任由宿主管理，安裝成功不表示既有 session 已重載。Codex AGENTS.override.md 遮蔽時拒絕寫入失效目標。

## Claude Code plugin

`.claude-plugin/marketplace.json` 宣告 marketplace `aget`，唯一 plugin `aget-skill-repo` 的 source 為 repo 根目錄；安裝指令見 [README](../README.md#a-claude-code-plugin)。plugin 由預設目錄載入 skills、agents 與 `hooks/hooks.json`，不寫 CLAUDE.md 規範區塊。`hooks/hooks.json` 以 `--plugin` 呼叫 record.mjs，事件與 setup 的 Claude hooks 相同。plugin 模式沒有 `--hooks` 開關，因此未設定 `MEMORY_VAULT` 時不寫 journal 也不輸出訊息；cwd 往上或家目錄已有啟用 hooks 的 setup 安裝時，journal 讓給該安裝。checkpoint flush 仍會執行，重複 flush 由鎖與 pending 刪除處理。Codex manifest 不使用此 hooks.json。

## checkpoint 輸入

```sh
node scripts/memory.mjs checkpoint < checkpoint.json
```

```json
{
  "vault": "/absolute/vault",
  "workspace": "/absolute/project",
  "task": "feature-name",
  "session": "actual-host-session-id",
  "status": "paused",
  "goals": [{"id":"G1","title":"交付指定行為","state":"pending"}],
  "inflight": null,
  "summary": "已做事項、決策、修改、驗證、未完成／阻塞及恢復條件。",
  "expectedHash": "MISSING"
}
```

status 為 active／paused／completed；goals state 為 pending／blocked／pass，pass 必須有 evidence 字串。inflight 未知為 null，已確認沒有在途工作為 []。completed 需所有目標 pass 且在途為空，但仍不自動刪除 handover。實際證據是否足夠由模型及適用驗收判斷，JSON 不會證明語意正確。

expectedHash 是既有 handover 完整 UTF-8 bytes 的 SHA256，新檔填 MISSING；回應返回新 hash。內容相同不重寫。修改目標集合須顯式 reviseGoals:true，且應有需求變更依據，不得刪減目標湊完成。metadata 與接續摘要同在 Markdown 中，兩種 Agent 均可直接讀取。

舊 handover 不會被 checkpoint 覆寫；核對相同任務、完整目標與證據映射後，可用 `scripts/migrate-handover.mjs` 輸入相同欄位及 migrationReason，expectedHash 指向原檔。它只轉換同一目標檔，拒絕把共享 board 當一般交接。

## 結案

採用新契約的 vault 先執行：

```sh
node scripts/enable-vault.mjs /absolute/vault
```

此命令在 memory.md、AGENTS.md、handovers/handovers.md 加入一致的 Aget 契約；需有既有 vault 入口。保留外部內容；契約被手改時拒絕覆寫。這是 schema 遷移，不是日常必跑。

完成 checkpoint 後呼叫 `node scripts/memory.mjs finalize < finalize.json`：

```json
{
  "vault":"/absolute/vault",
  "workspace":"/absolute/project",
  "task":"feature-name",
  "expectedHash":"checkpoint-returned-sha256",
  "statusPath":"projects/example/status.md",
  "statusExpectedHash":"MISSING",
  "distillation":{
    "kind":"new",
    "reason":"本次發現可重用的驗證方法",
    "knowledge":["knowledge/verification.md"],
    "sources":["sources/sources.md"]
  },
  "writes":[
    {"path":"sources/sources.md","expectedHash":"current-sha256","content":"完整來源目錄，保留原內容並新增來源"},
    {"path":"knowledge/verification.md","expectedHash":"MISSING","content":"# 驗證方法\n\n具體蒸餾。[來源](../sources/sources.md)\n"}
  ],
  "limitations":"仍適用的限制"
}
```

`existing` 使用已存在 knowledge／sources 連結，不提供 writes；`none` 只提供 reason，不提供知識連結或 writes。來源需為仍存在的 vault Markdown，不可用將刪除的 handover；知識本文須有實際 Markdown 來源連結。內容與目錄維護仍需遵循 vault 的導航契約。禁止修改 raw；一般 durable 寫入限 knowledge、projects 與 sources/sources.md。status 只替換該 workspace/task 的受管理區塊，保留其他任務。

知識保存及讀回、status 保存及讀回、來源／handover hash 複核後才刪除 handover。任何失敗保留交接；相同內容重試不重複新增知識或 status 區塊。刪除失敗時 status 可能已記完成，但 handover 仍存在，需重試清理；成功後重送同 hash 可回 ALREADY_FINALIZED。這不是跨檔案原子交易。

## 事件備援

里程碑立即 checkpoint 是主要保存方式。`node scripts/stage-checkpoint.mjs < checkpoint.json` 可先保存待寫 request，回傳 pending hash；變更既有 pending request 需 pendingExpectedHash。每個 session 只允許一條待 flush 任務，切換 task 前需先 flush，避免覆蓋。

hook 僅 flush 已有 request，不掃描 transcript、不呼叫模型、不 finalize。主輪 Stop 另以 `last_assistant_message` 首段在 vault `journal/log.md` 追加一行（vault 取 `--vault`，否則 `MEMORY_VAULT`；setup 以 `--vault` 寫入 hook 指令）。只有 cwd 往上最近一個啟用 hooks 的安裝會寫 journal，所以 user 與 project 同時安裝時不會重複寫入，也不會寫錯 vault，刪除 90 天前的 `<!-- aget-hook -->` 條目，stdout 輸出 `{"systemMessage":"Memory has updated!"}` 或「Memory 未更新：原因」。兩宿主 Stop 輸入皆含 `last_assistant_message`，systemMessage 會顯示給使用者，Codex Stop exit 0 時須輸出 JSON（2026-09-13 核對原文）。即使 pending 原標 completed，延遲事件也會降為 active／未知在途，留待正常工作重新驗收。只有 compact／clear 事件但未整理 request，無法憑空產生接續內容。

| 宿主 | 設定與事件 |
|---|---|
| Claude | .claude/settings.json：Stop、Notification、PreCompact、SessionEnd、TaskCompleted、SubagentStop 紀錄 hook |
| Codex | .codex/hooks.json：UserPromptSubmit 模型指引；Stop、PermissionRequest、PreCompact、SessionEnd、Interrupt、SubagentStop 紀錄 hook |

Notification 不是可靠通用閒置計時器，Codex 沒有此事件；Codex SessionEnd 與 Claude clear 語意不同。兩者均不可依事件推論任務已完成。依實際信任及版本載入，不跳過宿主信任檢查。[Claude 官方 hooks](https://code.claude.com/docs/en/hooks)、[Codex 官方 hooks](https://learn.chatgpt.com/docs/hooks)（2026-09-12 核對）。

## plan-board

`node skills/start-plan/scripts/plan-board.mjs` 從 stdin 接 JSON：

```json
{"action":"status","workspace":"/absolute/project","root":"/absolute/vault/plan-boards","taskId":"FEATURE-P01:IMPLEMENT"}
```

用法注意：`root` 必填；以 `file` 指定 board 時須在 root 內（不是 `path`）。stdin 的開頭 BOM（PowerShell 管線會帶）會被忽略。summary／evidence 內的 Windows 路徑反斜線會成為無效 JSON escape，請寫 `/` 或 `\\`。`hash` 回的是單一任務 contract 的 hash，所以仍需 `taskId`（或 plan＋task）；整份 board 的 hash（update 的 `expectedHash`）取自 `status`／`validate` 回傳的 `hash`。

action：resolve、hash、validate、status、claim、update、complete、register-session。可用 plan/task 取代 taskId，file 可明確指定 root 內檔案。status／validate／resolve 另回 `wave_candidates`（ready、依賴完成、contract 有 `Sign-off: none` 與 `Resources`，且資源不與 in_progress 或同波較前任務重疊）及 `wave_excluded`（task 與原因：`status:*`、`sign_off:*`、`resources_unknown`、`resource_conflict:<resource>@<task>`、`in_progress_resources_unknown:<task>`）；它只是機械候選，不取代 COORD 判斷。tasks 另回 contract 選填欄位 `model`、`effort`（COORD 選定的模型與建議 effort，未填為 null）。`Resources` 以逗號分隔、`NONE` 表示無互斥資源。update 加 status、claim、expectedHash、summary、evidence；舊 progress 以 `rN status: …` 一行移入 `- History:`，新到舊保留；進入 in_progress 需 caller 提供 claim，completed 需同 claim 及證據。待依賴未完成不能開工，已完成任務不能重開，其他 claim 不能接管。contract hash 保留 CRLF→LF 及 trim 規則；舊 Windows 路徑 hash 為後備查找。Node 介面以 JSON 取代舊 shell flags；不自動 Git、不強制末項 INTEGRATION。

## 一致性與故障界限

Aget 的合作寫入方使用 `.aget-write.lock` 與預期 hash；hook pending 與 vault 使用不同鎖。鎖忙時不強制搶佔。崩潰留下鎖時，確認原程序已停止、核對檔案與預期 hash，再人工移除鎖後重試；不以時間自動破鎖。檔案替換以同目錄 temp + rename，不保證突斷電持久性；不合作的外部寫入仍有 TOCTOU 窗口。發現衝突即保留資料並重新核對。

核心回歸：`npm test`；套件／相對連結：`npm run check`。Native Windows 及模型情境觸發需在對應宿主環境驗證，不能由本機 fixture 推導已通過。

### Claim

`claim` 一次完成認領、保存 budget、選用的 session 登記與讀回驗證，不需先取 `expectedHash`：

```json
{"action":"claim","root":"/absolute/vault/plan-boards","workspace":"/absolute/project","taskId":"FEATURE-P01:IMPLEMENT","claim":"worker-1","budget":{"model":"claude-sonnet-5-5","effort":"medium","maxMinutes":60,"maxRepairRounds":2,"verification":"node --test","approval":"actual authorization reference"},"session":{"name":"worker","host":"claude","sessionId":"<host-provided-id>","model":"claude-sonnet-5-5","effort":"medium","source":"host-report"}}
```

- 缺少欄位、依賴未完成、已被認領或狀態不符時回 `CLAIM_BLOCKED`，一次列出全部原因，board 不變。
- 已在 ready 保存的有效 budget 可省略；釋放後重新認領須提供新 budget。月預算確認與 `usageApprovals` 規則和 `update` 相同。
- session 預設登記為 `dispatched`；更新既有 `standby` 列時傳該列的 `id`。
- `TASK_CLAIMED_SESSION_FAILED` 表示認領已保存但登記失敗，依 `sessionError` 修正後用 `register-session` 補登，不重新認領；補登完成前不派工。`TASK_CLAIMED_READBACK_FAILED` 表示認領已保存但讀回失敗，以 `validate` 重讀。

### Session registration

`status` 回傳 `tasks`、`sessions` 和整板 `hash`。新增待命登記時使用實際 root、workspace、hash 與宿主路由 ID。

```json
{
  "action": "register-session",
  "root": "<vault>/plan-boards",
  "workspace": "<workspace>",
  "taskId": "PLAN-P01:TASK-01",
  "expectedHash": "<status.hash>",
  "session": {
    "name": "任務執行者",
    "host": "codex",
    "sessionId": "<host-provided-id>",
    "model": "gpt-6.2-sol",
    "effort": "medium",
    "source": "host-report",
    "state": "standby"
  }
}
```

以回傳的 `session.id` 更新同一登記，可只傳變更欄位。COORD 可傳選用的 `taskName`。重新啟動執行時先將舊列標為 `released`，再新建登記。使用 `dispatched` 記錄已派工，`historical` 記錄歷史。遇到寫入衝突先讀取最新 status。PowerShell 使用 UTF-8 將 JSON pipe 至 Node，Bash 使用 stdin 重導；Markdown 是持久資料來源。

### Usage attribution

認領後、執行前，將已核對實際宿主識別的 registry 列改為 `dispatched`。`session.accountId` 可填使用者確認的本機中性帳號別名，`session.accountClass` 填已知方案類別；缺證可省略，帳號切換時同列重新登記，明確未知填 `accountId: null`。同一次 board 原子更新在任務 PROGRESS 保留 `Usage-Bindings` 區間。區間包含 claim、宿主、識別、帳號、開始及結束時間，舊區間不被新帳號覆蓋。`released`、`unavailable` 或任務離開 `in_progress` 時結束區間；新的 claim 及 `/clear` 接續重新登記。舊 board 無區間時不回推開始時間，讀取不改寫 hash。

一般非 board 工作可在開始及交回時使用 `node scripts/usage-ledger.mjs start-unplanned --host codex --session-id <actual-id> --account-id <alias>` 與 `end-unplanned --host codex --session-id <actual-id>`；`--account-id unknown` 明確移除已知帳號歸屬。切換帳號或 `/clear` 先結束原區間。請以宿主實際 session 或子代理識別登記，路由顯示名稱不等於請求識別。登入方案類別不足以辨別帳號。

Claude Code 對話紀錄若含付費組織標記，同步時以其雜湊自動歸帳，同一電腦切換公司與個人帳號時不需逐次登記。各帳號登入後在該帳號的新 session 收到首次回覆後執行一次 `node scripts/usage-ledger.mjs bind-account --account-id <alias>`（session 取自 `CLAUDE_CODE_SESSION_ID`，或以 `--session-id` 指定），已匯入的同組織用量一併歸屬；帳本與輸出不含原始組織識別。未指定帳號的 `dispatch-check --host claude` 以目前 session 的最新標記選定帳號。沒有標記或未綁定的用量維持未知，`unattributedKnownUsd` 列出該宿主當月未歸屬的已知金額；與手動登記衝突時亦為未知。此標記是未公開的宿主格式，改版可能消失；同一 session 中途切換帳號是否立即寫入新標記尚未驗證，切換後請開新 session。Codex 仍使用手動登記。

`usage-ledger.mjs sync`／`summary` 可傳 `--board-root <vault>/plan-boards`（或以 `MEMORY_VAULT` 提供 vault）；兩宿主使用同一 ledger 與 board root。`taskAttribution.groups` 依宿主、帳號、claim 彙總唯一請求，未規劃但有明確區間為 `unplanned`，缺證或衝突為 `unattributed`。子代理以已登記實際識別或可證明的父 session 區間歸屬；資料不足留未知。分組的已知等值小計、請求數與各帳號月度總額一致，未知金額仍為 null；`issues` 提示缺少或無法讀取的區間來源。單獨查帳不輸出請求、session 或原始內容。

checkpoint 選用 `usageSummary` 陣列保存任務彙總快照，每列只含 `month`（YYYY-MM）、`host`、`accountId`（未知為 null）、`requests`、`pricedRequests`、`unknownRequests`、`knownEquivalentUsd`（無可計價請求為 null）。每個月、宿主、帳號一列。接續未傳時保留原快照，finalize 將其寫入 project status 後才刪交接；歷史重新匯入仍以 ledger 與保留的 board 區間為準。

### Usage collection and display

共用帳本需要 Node.js 22.13+（含 `node:sqlite`）。PATH 上的 Node 較舊時，帳本 CLI 改用 setup 記錄於 `.aget/installation.json` 的 Node 重跑一次；setup 本身須以 22.13+ 執行。預設帳本位於使用者 home 的 `.aget/usage-ledger.sqlite`。兩宿主皆可執行同一 CLI；`--db`、`--home` 可指定隔離帳本及資料來源，`--board-root` 則指定任務歸屬來源，未給定時依 `MEMORY_VAULT` 或 Aget user 安裝的 vault 設定。

```sh
node scripts/usage-ledger.mjs sync
node scripts/usage-ledger.mjs summary --host claude --account-id account-one
node scripts/usage-ledger.mjs set-budget --host claude --account-id account-one --account-class enterprise --usd 100
node scripts/usage-ledger.mjs set-budget --host claude --account-id account-one --usd off
node scripts/usage-ledger.mjs sync --full
```

月預算按宿主及中性帳號別名獨立，設定完才啟用。選定帳號的等值、已知小計、未知用量與實際帳單欄位分列；原生額度不換算成預算金額。Codex CLI 會提供日誌中可辨識的原生額度觀測（含時點、方案類別、百分比及重置時間），依已知帳號區間顯示，缺資料或未知歸屬保留未知。Claude Mod 沿用宿主原生額度讀數，以 `summary --dashboard --host claude` 查詢同一帳本的白名單彙總；選用 `--session-id` 自目前區間辨識帳號，選定別名與已知區間衝突則不選用。

`sync` 只重新解析新增或檔案狀態改變的來源，快取保留白名單計量觀測，仍對所有來源重做唯一請求合併；首次、解析器版本變動及每 24 小時重新完整解析，`--full` 可立即補驗。檔案消失保留歷史且提示覆蓋缺口。背景 hook 在帳本存在後的 Stop、SessionEnd、SubagentStop 事件排程同步，以五分鐘區間節制同機重複工作；既有交接與 journal 回覆照常。使用者可隨時手動同步，CLI 顯示最後同步時間。未啟用 hooks 的安裝使用手動同步。實際宿主事件及 Codex 原生欄位覆蓋情況需依新會話驗證。

### Plan acceptance

plan-board action `complete` 明確完成計畫：提供 `expectedHash`、非空 `reviewer`、非空 `evidence` 及 `inflight: []`。所有 Task 須 completed；失敗回 `PLAN_TASKS_INCOMPLETE` 或 `PLAN_ACCEPTANCE_REQUIRED`。最後 Task 完成不再自動完成計畫。evidence 記錄整體完成條件、Sign-off、必要驗證及使用者明確豁免；語意由驗收者負責，工具不解析自然語言。舊 completed board 可讀。

### Dispatch budget

新派工使用現有 update；budget 與 claim 同次原子保存。可先在 ready 狀態保存預算，再認領。缺預算不影響 status／validate 讀取舊 board，但從 ready／waiting／blocked 進入 in_progress 回 DISPATCH_BUDGET_REQUIRED，且不寫入。舊 in_progress 任務可回報及完成。

~~~json
{"action":"update","root":"/absolute/vault/plan-boards","workspace":"/absolute/project","taskId":"FEATURE-P01:IMPLEMENT","status":"in_progress","claim":"worker-1","expectedHash":"latest-board-hash","budget":{"model":"claude-sonnet-5-5","effort":"medium","maxMinutes":60,"maxRepairRounds":2,"verification":"local node tests; external scan unavailable, remains unverified","approval":"reference to actual task/batch authorization","tokenEstimate":"unknown","costEstimate":"unknown"}}
~~~

budget 必填 model、effort（建議值或 n/a）、maxMinutes（正整數）、maxRepairRounds（非負整數，0 表示不修補）、verification、approval（實際授權依據；本機檢查可引用原任務授權）。tokenEstimate／costEstimate 是選填估值，未知寫 unknown，不代表硬限制或訂閱扣款。額外模型／付費 API 仍依測試預算取得該批授權；工具只檢查欄位，不驗證文字真實性。時間是必要的退場界線，額外呼叫上限可記於 approval／summary，由執行者及 COORD 控制。

Budget 以單行 JSON 保存在 PROGRESS。首次進入 in_progress 由工具設定 startedAt，caller 不設定此欄。一般更新保留預算；替換既有預算須提供 budgetReason，舊值與理由保留 History。blocked 恢復保留 startedAt 與已用修補輪數；到期需實際續行授權及新 budget／budgetReason，時間上限仍相對原 startedAt。ready／waiting 釋放 claim 後再認領，須明確提交新 budget，才為新 claim 起算。修補輪數及 attempt 記 summary／證據，工具不計數、不自動增加額度。

status／validate／resolve 的 tasks 新增 budget 與 dispatch（budget_ready、reasons、near_limit、expired）。80%／到期按 startedAt 計算，不使用 Updated；只是讀取當下的提示，不會停止外部 session。wave_candidates 維持資源候選語意，派工仍須額外檢查 budget_ready、依賴與授權。錯誤或重複 Budget 行回報缺口，不使舊 board 整體不可讀。PLAN_NOT_FOUND 提供解析路徑及 board root（`<vault>/plan-boards`）提示，不靜默搜尋或切換 root。

### Monthly account control

月度預算使用 API 等值成本。只有已明確設定預算的執行工具與帳號啟用控制；未知帳號或帳本不可用回傳警告，未設定的帳號回傳 `inactive`。先同步本機帳本，並核對實際執行者的帳號別名，不能以 COORD 的帳號或方案類別代替。既有派工的時間、修補輪數及驗收上限照常適用。

在既有 `update` 的 `budget` 內加選用的 `accountEstimates`，依這次 claim 的每個執行工具／帳號填剩餘驗收範圍估算：

```json
{"accountEstimates":[{"host":"claude","accountId":"account-one","remainingUsd":8.5},{"host":"codex","accountId":"account-two","remainingUsd":null}]}
```

未知金額填 null，未知帳號填 `accountId: null`。工具自動保存目前 `estimateAt`（或傳已知估算時間的 ISO UTC 字串）。更新剩餘估算時傳新值、新估算時間及 `budgetReason`。同一 claim、工具、帳號只預留一次，扣除估算時間起已歸屬的唯一請求已知等值金額，至少為零；父子代理或重匯不增加預留。釋放、blocked、完成後停止預留；帳號切換後核對並更新剩餘工作分配，已花費仍依原區間歸屬。跨台北月界線保留剩餘估算並扣除先前月已執行部分，當月用量另計。

`update` 認領／恢復及 `register-session` 派出新執行者時，在 board root 同一寫入鎖內核對該帳號已知用量、所有 active claim 預留及本次估算。`usageControl` 回傳每個帳號的已知金額、未知狀態及提示；已知投影達 80% 提醒；未達 80% 但已花費比例領先當月時間進度 20 個百分點以上時，以 `monthly_budget_ahead_of_pace` 提醒。單一任務估算達月預算 20%（100 USD 預算即 20 USD，提示 `large_task_estimate`）或已知投影達 100% 的新派工需明確授權，拒絕寫入時原 board 不變。進行中的同一 claim 更新仍可保存剩餘驗收範圍及進度，即使已達上限亦回傳提醒。估算、未歸屬用量或來源缺漏會顯示不確定性，不能把未知成本視為零；實際請求已送出後可能超支。跨獨立 vault 的預留不能由本次 board root 證明，兩宿主應使用相同 root。

授權使用 `update` 或 `register-session` 同次請求的 `usageApprovals` 陣列（每個實際執行帳號一筆），必須有使用者當次授權的依據：

```json
{"usageApprovals":[{"host":"claude","accountId":"account-one","month":"2027-01","claim":"attempt-one","reference":"本次已核准超額範圍","maxKnownProjectedUsd":110,"allowUnknown":true}]}
```

`maxKnownProjectedUsd` 是使用者核准的已知投影上限；只有使用者同意不完整資訊的不確定性才填 `allowUnknown:true`。工具將實際核對金額、授權時間、claim 身分及月分記入可追蹤的 `Usage-Approvals` 進度欄位。相同 claim 的同帳號派工只有在同月、核准範圍內才沿用；其他 claim、帳號、月份或超出核准上限須重新確認。單純修訂時間／修補預算與普通 task `approval` 不等於超額授權。工具不自動切換模型。

一般非 board 工作或獨立額外模型呼叫前，以相同 ledger、board root 及實際執行帳號檢查（`--session-id` 只能使用已證明的執行者 session）：

```sh
node scripts/usage-ledger.mjs dispatch-check --host claude --account-id account-one --remaining-usd 3
node scripts/usage-ledger.mjs dispatch-check --host claude --account-id account-one --remaining-usd 3 --dispatch-id attempt-one --approval-reference approved-scope --approval-max-usd 110 --allow-unknown
```

未知估算用 `--remaining-usd unknown`。新派工待確認回 exit 2 及 `confirmationRequired:true`；第二條指令僅在實際授權相符時執行，`authorizationRecorded:true` 表示本機帳本已保存授權。既有執行者核對進行中的剩餘範圍可用 `--continuing`，此參數不能代替新派工確認。未規劃工作不產生 board claim 預留，並行的大型工作以 board 管理互相競爭的預留。

2026-12 建置期間先使用本機 fixture、回測及已授權 Codex 工作，Claude 額外模型呼叫只保留必要且已核准的批次，超額時列明剩餘驗收、預估成本或未知及次數上限。2027-01 監控開始時，用已確認的中性帳號別名設定或核對公司 Claude Code Enterprise 帳號使用者自訂月預算（100 USD），其他帳號依各自設定。先執行 `sync` 及 `summary --host claude --account-id <alias>`，確認台北月份、預算、未知歸屬及同步狀態；新工作登記實際帳號，派工前查 `usageControl`／`dispatch-check`，中途核對剩餘估算及已知投影，月底核對各帳號結果。未設定的帳號仍可統計。供應商實際帳單及原生額度另看 dashboard，不能用等值金額替代。


### Usage calibration

`node scripts/usage-ledger.mjs calibrate` 讀取既有帳本與區間登記，依月份、宿主、帳號別名、已知模型、觀測 effort、任務類型、規模、子代理及返工標記輸出聚合報表。缺模型、effort 或分類證據時保留 unknown。只有 agentId 或父 session 的明確子代理證據才計為 subagent，其餘 actor 保留 unknown。查詢本身不掃描對話、不改寫 board 或模型配置。

選用 `--evidence <local-file>` 提供經核對的任務分類及完整性紀錄。此 JSON 可由執行／驗收證據整理，`claimKey` 使用共用帳本 `summary` 的 `taskAttribution.groups` 欄位；禁止從自由文字猜測。例：

```json
{
  "attempts": [
    {
      "claimKey": "[\"demo--fixture/PLAN-P01:TASK\",\"attempt-one\",\"2026-12-01T00:00:00.000Z\"]",
      "taskType": "implementation",
      "size": "small",
      "repairRounds": 1,
      "usageComplete": true,
      "taskHistoryComplete": true,
      "reference": "verified-evidence-one"
    }
  ]
}
```

任務類型選用 implementation、bugfix、review、research、documentation、testing、planning、maintenance、analysis、other；規模 small、medium、large。未知資料省略。repairRounds 為本輪實際修補次數，未確認省略。completed 採 board 完成證據；依實際退場證據可在已結束的區間另填 outcome 為 failed 或 abandoned，暫停本身不證明失敗。usageComplete 只在已核對該次嘗試所有執行區間及唯一請求均完整入帳時填 true；taskHistoryComplete 只在已核對該任務所有嘗試已納入時填 true。仍在執行的嘗試須另提供 completeThrough（已核對用量完整的 ISO 時點，且其宿主完整掃描已覆蓋該時點）。reference 為中性證據索引，實際驗收證據留在既有工作紀錄，避免寫入對話或個資。報表不輸出 claimKey、session、request 或 reference 的內容。

完成任務成本包含已證實的前次失敗、放棄及子代理等值。只有完整計價、完整任務歷程、明確類型／規模及單一已知宿主、帳號、實際模型、effort 的樣本進入可比群組；其他請求、嘗試仍列入聚合及未知原因。每組至少 5 個完成任務才報 nearest-rank P50、P80。P50 為歷史已完成任務的中位成本，作最低可行預算估列的起點；P80 為規劃估計。兩者以 API 等值計量，實際完成可能超過估計。回測逐任務只取開始前已完成的可比樣本，呈現實測樣本數、平均絕對誤差、平均百分比誤差及 P80 覆蓋率，無足夠樣本標 null。分類及完整性由證據提供者明確確認，回測依當時任務時間排序成本，不假設可重建當時所有分類資料。

```sh
node scripts/usage-ledger.mjs calibrate --evidence <local-file>
node scripts/usage-ledger.mjs calibrate --evidence <local-file> --host codex --account-id account-one --task-type implementation --task-size small --model gpt-6.2-sol --effort medium
```

估算限定指定帳號、模型、effort、類型及規模；省略 model／effort 可查詢具足夠樣本的比較選項，按已完成成本及樣本數排序，另列失敗、放棄及未知結果供決策，避免自動更換配置。執行中另傳 `--session-id <actual-id>`，只採目前有證據的 claim 及帳號，扣除該任務已核對等值；remainingUsd 為剩餘 P80，estimateAt 為該用量時點；估計已扣除該時點以前的用量，交給 accountEstimates 後由預留機制扣除該時點起的新用量。缺少完整性、帳號、樣本或配置證據時保持未知，以剩餘工作步驟估算。選用 `--as-of <ISO-time>` 可重跑歷史截止點；月份在聚合列中提供，跨月任務成本仍按完整嘗試加總。
