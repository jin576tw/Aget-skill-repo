# Session 登記與識別

登記待命、放行、聯絡或核對 session 時使用。JSON 欄位見 [runtime](../../../docs/runtime.md#session-registration)。

## 待命與放行

- 任務 session 讀完契約後，以 `register-session` 登記或更新自己的 `standby` 列。依賴未完成也可登記；登記不取得 claim。
- COORD 核對 Plan-ID、Task-ID、context、依賴與資源後放行，將登記改為 `dispatched`；直接派出的子代理取得宿主回傳後也要登記。失聯標 `unavailable`；缺少聯絡工具時提供可轉貼的派工訊息。
- 執行者只操作自己的列；COORD 可設定 TASK 顯示名稱及補登歷史。任務狀態、進度及 claim 仍走 `claim`／`update`。
- `/clear` 後 session 承接新任務時，先將舊列標 `released`，再建新列。
- 更新前取 `status` 的 hash，衝突時重讀。

Session ID 使用宿主提供的路由識別；待命時取不到填 `unavailable` 並告知使用者，歷史缺證填 `unknown`。配置來源用 `host-report`、`launch-args`、`dispatch-history` 或 `unknown`；保留宿主原始 effort，確認不支援才填 `n/a`。

認領後、執行前登記 `dispatched`，可附已確認的 `session.accountId`（本機中性別名）與 `session.accountClass`。帳號切換時重新登記，缺證保留未知，方案類別不代表帳號；規則見 [usage attribution](../../../docs/runtime.md#usage-attribution)。

## 取得 session id

- **Claude Code**：使用 start-plan 或 plan-coord 載入時展開的「目前 Claude session id」。若看到的仍是未展開的 placeholder，不可登記該字串；改取 SessionStart hook JSON 的 `session_id`，或請使用者以 `/status` 確認；不要假設 shell 有同名環境變數。
- **Codex**：在頂層任務的 shell 讀取 `CODEX_THREAD_ID`（POSIX：`printenv CODEX_THREAD_ID`；PowerShell：`[Environment]::GetEnvironmentVariable('CODEX_THREAD_ID')`）。沒有值時只採用宿主明確提供的目前 thread id，不憑標題或時間猜測。巢狀 CLI／子程序可能繼承父任務的值，須以其啟動結果為準。

## 聯絡

- **Claude Code**：`SendMessage` 只認 `ListAgents` 列出的名稱，不認 session UUID；`/clear` 也會換新 UUID。登記時在 Name 欄附註該名稱（例 `claude-code (docs-14)`）；對不上時向候選 session 發身分確認，以回覆核對。
- **Codex**：以 `list_threads`／`read_thread(threadId)` 核對，再用 `send_message_to_thread(threadId)` 派工。
- 配對鍵為 Host＋Session-ID。跨宿主沒有可用聯絡工具時提供轉貼訊息，不混用兩邊的 id。
