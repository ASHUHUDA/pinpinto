# PinPinto 项目协作规则

本文件记录 PinPinto 仓库内的项目级执行边界。全局规则仍然适用；若发生冲突，以更具体、更安全的规则为准。

## 目标与成功标准

- PinPinto 是面向 Chrome、Edge 和 Firefox 的 Pinterest 图片采集与批量下载扩展。
- 核心体验：页面识别图片，用户可手动勾选下载，也可开启自动滚动与自动分批下载。
- 浏览器自动下载成功标准：开启自动下载后自动启用自动滚动；每达到设定批次数量就暂停滚动、下载当前窗口；浏览器确认 ZIP 和补救单图下载都进入终态，并收到页面端压缩确认后，才释放页面记录并继续下一批。
- aria2 成功标准：单图和手动批量以 RPC 接收成功为交接，不宣称落盘；新自动任务始终走浏览器 ZIP，不受手动批量 aria2 偏好影响。旧 aria2 自动会话保留窗口交接/明确跳过与页面确认后推进的兼容语义；断线/不可信响应停止且不重放，保留当前窗口。
- 多浏览器成功标准：`dist` 始终保留 Chrome / Edge 构建，Firefox 构建进入独立 staging / artifact，避免误加载 manifest。

## 可改 / 禁改范围

- 可改：`src/`、`scripts/tests/`、`docs/`、README、manifest 与构建脚本中的项目逻辑、契约测试和说明文档。
- 谨慎改：批量任务状态机、浏览器下载监听、页面记录压缩、E2E 选择器、manifest 权限和 release 脚本；改动后必须跑对应最小验证。
- 默认不改：`dist/`、`artifacts/`、`.e2e-dist/`、`playwright-report/`、`test-results/` 等生成物。
- 禁止无确认操作：`git push`、`git reset --hard`、远端发布、生产配置/权限扩大、不可逆删除或迁移。
- 工作区已有未提交改动时，不要 reset、覆盖或大范围格式化；先判断是否与本次任务冲突。
- `.agents/` 是仅本机的协作记忆目录，必须保持忽略，不得重新加入 Git 或发布包；取消跟踪时保留本机文件，不重写 Git 历史。

## 目录地图

- `src/background.ts`：浏览器事件与消息入口。
- `src/background/batch-coordinator.ts` / `batch-window-lifecycle.ts`：后台批量任务生命周期、窗口提交恢复、取消、下载结算与自动批次 cursor 推进。
- `src/background/batch-download.ts` / `batch-zip-adapter.ts` / `blob-runner.ts`：图片抓取、并发 ZIP 打包流与浏览器补救下载。
- `src/background/aria2-client.ts` / `aria2-config.ts` / `aria2-batch-window.ts`：本机 RPC、可信设置入口、逐张交接与持久化窗口状态。
- `src/background/aria2-secret-store.ts`：扩展自身 IndexedDB 中的长期密钥保存、旧会话迁移与清除。
- `src/shared/aria2-controls.ts`：弹窗和侧边栏共用的 aria2 设置与连接测试。
- `src/content.ts`：页面图片扫描协调、选择覆盖层和内容脚本消息入口。
- `src/content/auto-batch-session.ts` / `auto-scroller.ts` / `pin-metadata.ts`：自动批量窗口、非重叠自动滚动控制与画板/图片元信息提取。
- `src/content/session-store.ts`：页面图片记录、选中状态和自动批次压缩。
- `src/shared/batch-task.ts`：批量任务共享类型。
- `src/shared/download-batching.ts`：自动批次数量、窗口切片与规范化。
- `src/shared/download-actions-core.ts` / `extension-panel-core.ts` / `extension-panel-base.css`：弹窗与侧边栏共用的设置同步、进度渲染、多语言与基础样式。
- `src/popup.ts` / `src/sidebar.ts`：弹窗和侧边栏控制界面。
- `src/popup/download-actions.ts` / `src/sidebar/download-actions.ts`：下载、自动滚动和自动批次 UI 动作。
- `scripts/tests/`：Node 契约测试和行为测试。
- `scripts/release-push.mjs`：版本同步、本地发布门禁、release commit/tag 与原子推送入口。
- `e2e/`：确定性的扩展端到端测试。
- `manifest.config.ts`：CRX manifest 源配置。

## 自动下载业务术语

- `autoBatchLimit`：每批自动下载图片数量，输入需规范化到允许范围。
- `downloadImages(mode: auto)` / `startAutoBatchSession`：后台启动自动批次任务并通知内容脚本。
- `autoBatchWindowReady`：内容脚本在完整批次或滚动耗尽尾批可下载时发送的窗口。
- `commitAutoBatchWindow`：后台在浏览器下载结算后要求页面压缩并释放已下载窗口。
- `resumeAutoBatchSession`：页面确认压缩后，后台推进 cursor 并恢复下一轮滚动。
- `finishAutoBatchSession`：页面滚动耗尽且没有剩余窗口时结束自动任务。
- 自动批次必须保持单活动窗口、cursor 对齐；浏览器模式下载终态先于页面压缩，旧 aria2 自动会话以明确交接/明确跳过先于页面压缩。单图未设置时默认 aria2，已有明确偏好保留；未配置或未授权时明确报错，不静默回退。
- 用户于 2026-10-05 确认 aria2 密钥默认长期保存：只存扩展自身 IndexedDB（不加密），不得进入 `storage.sync/local`、任务快照、日志或内容脚本消息；设置消息只允许 popup/sidebar，读取只返回是否已保存，UI 固定圆点掩码在保存和重开后保留，不回填真实密钥、不得把掩码作为新密钥。留空和换地址沿用密钥，显式清除阻止旧会话密钥复活；存储失败不得静默改为无密钥请求。
- aria2 端点只允许 localhost/127.0.0.1，用可选权限授权，禁止重定向和自动重放。每次提交指定唯一 GID 防浏览器底层 POST 重发。

## 版本策略

- 每次功能变更必须在该次交付中更新版本号，不等发布时补改；按完整功能交付升级，不因同一功能拆成多次 commit 重复升级。
- 小调整或兼容性修复升补丁版本；新增能力或明显功能增强升次版本并清零补丁；不兼容变更升主版本并清零次版本/补丁。主版本升级须同时处理发布脚本当前仅支持 `1.x` 的限制。
- 同步 `package.json`、`manifest.config.ts`、`popup.html`、`sidebar.html` 的版本，并通过版本一致性测试、重新构建和生产包审计。
- 已在功能交付中升级版本时，正式发布显式传入 `release:push -- --version=X.Y.Z`，避免默认补丁递增造成二次升版；推送与发布仍须用户确认。

## 验证命令

优先使用 Windows PowerShell，并通过仓库固定的 Corepack/pnpm 版本运行命令。

### 浏览器审查范围

- 版本发布前进行全量浏览器审查，覆盖全部功能与核心交互，并执行下方完整发布门禁；优先复用完整 E2E 证据，仅对自动化无法验证的部分补充真实浏览器检查，避免重复审查。
- 单项 bug 只允许对该功能进行定向浏览器审查，覆盖复现路径、修复结果和该功能内的回归场景；不得扩大到无关功能或运行完整 E2E。
- 日常开发默认不启动浏览器审查；类型检查、Node 行为/契约测试和构建能证明结果时，不额外打开浏览器。确需验证真实 DOM、浏览器 API、下载落盘或视觉交互时，仅审查本次功能。
- 启动前说明触发原因、目标功能和用例范围；用具体 spec 和必要的 `--grep` 限定范围，先通过 `--list` 确认匹配。详细步骤见 `docs/testing.md`。

### 日常最小验证

```powershell
corepack.cmd pnpm install --frozen-lockfile
corepack.cmd pnpm exec node --test scripts/tests/auto-batch-session.test.mjs scripts/tests/batch-coordinator.test.mjs scripts/tests/download-settings.test.mjs scripts/tests/source-contracts.test.mjs
corepack.cmd pnpm run verify
git diff --check
```

确需浏览器证据时，按目标功能运行定向用例，不因触及 E2E 选择器、页面覆盖层、下载落盘或 Pinterest 分类就直接启动全量审查。示例（仅验证批次数量提示）：

```powershell
corepack.cmd pnpm exec playwright test e2e/settings-controls.spec.ts --grep "batch tooltip" --list
corepack.cmd pnpm exec node scripts/build-e2e.mjs
corepack.cmd pnpm exec playwright test e2e/settings-controls.spec.ts --grep "batch tooltip"
```

Chromium 仅在首次使用或缓存缺失时安装，见 `docs/testing.md`。

### 发布前完整门禁

按 `docs/testing.md` 执行：

```powershell
corepack.cmd pnpm run verify
corepack.cmd pnpm run audit:dependencies
corepack.cmd pnpm run build:browsers
corepack.cmd pnpm run audit:production
corepack.cmd pnpm run test:e2e:full
git diff --check
```

正式发布统一使用 `corepack.cmd pnpm run release:push -- --version=X.Y.Z` 发布功能交付时已选定的版本。若未传版本，该命令会默认递增补丁版本；推送 `main` 与 tag 前仍须确认。只有用户明确保留真实交互验证时才可传 `--skip-e2e`；该参数仅跳过本地 E2E，不豁免发布前全量浏览器审查，远端 tag workflow 仍必须通过完整 E2E 后才能创建 Release。

## 代码与文档约束

- 修改前先检索相关代码、配置、测试和文档；版本敏感内容优先查官方或一手来源。
- 单个生产代码文件超过 700 行时进入拆分评估；继续修改超长文件需说明不拆理由。
- 保持现有消息契约：`downloadImages(mode:auto)`、`startAutoBatchSession`、`autoBatchWindowReady`、`commitAutoBatchWindow`、`resumeAutoBatchSession`、`finishAutoBatchSession`。
- 不要第一轮重命名兼容用的 `pinvault-*` DOM class、data attribute、事件名或 storage key，除非同时确认 E2E、覆盖层和旧用户迁移不受影响。
- 可见品牌文案、注释和静态 HTML 应使用 PinPinto；上游致谢、LICENSE 和兼容 key 属于允许保留的历史来源。
- 改完先跑最小有效验证，再做代码审查；没有验证证据不要宣称完成。

## 交付偏好

- 默认最小补丁，尊重仓库现有结构，不做无关格式化、重命名或大范围重排。
- 聊天回复结论先行，说明改了哪些文件、跑了哪些验证、还剩什么风险。
- 复杂方案或排障复盘写入 Markdown 文档；聊天只给摘要和文档位置。
