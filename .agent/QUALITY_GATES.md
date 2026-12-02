# Quality Gates

> 验证强度按风险和交付时机匹配。日常开发、合并验证和正式发布不得混为一次动作。历史门禁证据已移至 [`docs/archive/QUALITY_GATES_HISTORY.md`](../docs/archive/QUALITY_GATES_HISTORY.md)。

## 命令

| 目的 | 命令 | 内容 |
|---|---|---|
| 定向内循环 | `pnpm verify:quick -- <test-file...>` | 仅运行指定 Vitest 文件；不构建、不打包、不改状态 |
| UI 合并验证 | `pnpm verify:ui` | typecheck、lint、Web build；不自动运行测试、不生成安装包 |
| 跨层合并验证 | `pnpm verify:full` | UI 合并验证 + 前端全量测试 + Rust 测试；不生成安装包 |
| 本地候选打包 | `pnpm release:build` | 仅 Tauri/NSIS；不更新发布状态或哈希记录 |
| 正式里程碑发布 | `pnpm release:prepare ...` | 完整验证、Tauri/NSIS、状态、文档和哈希收口 |
| 正式跨层补丁 | `pnpm release:patch -- <version> <summary>` | 完整验证、Tauri/NSIS、状态和哈希收口 |
| 正式纯 UI 补丁 | `pnpm release:patch:ui -- <version> <summary>` | typecheck、lint、Tauri/NSIS、状态和哈希；不跑前端/Rust测试 |
| 文档检查 | `pnpm docs:test` / `pnpm docs:check` | 文档自动化测试与一致性检查 |

## 长命令进度

用 `pnpm work:watch -- -- bash scripts/windows-project.sh release-build` 监测 Windows 候选构建，或用 `pnpm work:watch -- -- pnpm verify:ui` 监测前端检查。默认每 30 秒报告日志静默时间与可见子进程的 CPU 活动，连续 120 秒无进展会提示。可在第二个 `--` 前加 `--interval 15` 或 `--quiet 180`。任务输出单独留在临时日志，可用 `--log` 指定一个尚不存在的文件。

脚本沿用命令的退出码。提示是观察结果，命令可能在等待 I/O、锁或外部输入。WSL 无法直接读取跨边界 Windows 子进程的 CPU；需观察 Windows 原生 CPU 时，在 Windows 终端使用 `node scripts/watch-work.mjs -- cmd.exe /d /c pnpm verify:ui`。工具启动前的权限确认需要在会话里查看。

## 默认工作流

1. 普通开发默认先完成代码，不自动运行测试；允许明确交付为“代码已完成，未自动验证，等待用户体验”。
2. 用户反馈足以验证的 UI、文案、布局和交互手感，由用户实际使用发现问题；Agent 不为形式完整主动扩展测试。
3. 只有修复复杂逻辑、容易复发的缺陷或用户明确要求时，才用 `verify:quick` 跑少量相关测试。
4. 一批 UI 代码需要静态收口时可运行 `verify:ui`；高风险跨层改动或正式大版本使用 `verify:full`。
5. 只有用户明确需要可安装包、正式补丁或里程碑发布时，才运行 Tauri/NSIS、状态和哈希门禁；不提前重复其包含的检查。
6. 同一公开版本不得对应多个不同二进制；未公开候选可由 `release:build` 本地覆盖，但不登记为正式发布。

## 风险分级

2026-10-13用户再次提醒减少无必要的完整检查：开发复现/修复优先最小定向测试，full只按风险做批次收口；旧缓存或无关单项超时先定向复核，不机械重跑整套。若分段验证则记录实际结果，不称整体full已通过；新增跨层变化或系统性未知影响才重新full。用户的自动构建/推送偏好不增加验证次数。

| 改动 | 最低验证 |
|---|---|
| 纯文档 | 相关格式/链接检查；触及生成区块或状态规则时再跑 `docs:test`、`docs:check` |
| 文案、CSS、局部组件 | 默认不跑测试；用户体验或代码审查即可，必要时 `verify:quick` |
| 前端领域逻辑、编辑 schema、依赖 | 只跑最相关测试；批次收口可用 `verify:ui`，不默认全量 |
| Rust、Cargo/Tauri 配置、数据库、文件仓储 | 定向 Rust/前端测试；交付代码前 `verify:full` |
| 备份、恢复、加密、权限和秘密 | `verify:full` + 相关失败路径与安全边界复核 |
| 正式安装包 | 对应风险验证 + Tauri/NSIS + 哈希与发布文档 |

`verify:ui` 不运行任何测试，仅提供静态检查和 Web 构建。Rust、Cargo/Tauri、数据库、文件仓储、备份恢复、加密、秘密或权限边界仍使用 `verify:full`；普通低风险任务可以不运行任何 verify 命令，但必须在交付时如实说明。

## 文档与状态触发

- 普通修复、定向测试通过和中间实现步骤不更新全套状态文档。
- 只有里程碑、发布状态、计划、架构、风险、用户决策或验收结果发生实质变化时，才更新对应文档。
- 同版本未发布反馈只更新原反馈项；形成正式补丁版本时再更新 CHANGELOG、发布状态和安装包记录。
- README、产品文档和 Roadmap 只在其事实确实变化时更新，不作为每个任务的固定打卡项。

## 当前基线

- DEC-072跨层候选已分段收口：初始类型/Rust事件派生错误修复后，前端128文件541项与Rust93可执行项/4公开探针忽略通过；30项初始、末尾7项/10项相关定向、verify:ui与最终lint通过。不将失败后分段续跑说成verify:full单次退出0，最终Release覆盖最后tsc/Web构建。独立歌词协议/旧key/控制和验证后PCM衔接覆盖，无真实语音或原生多屏保证，Windows产物证据只见PROJECT_STATE。

- 正式里程碑为M12/2.0.0，已交付待自然验收；详细状态由project-status.json生成，不再沿用“M9进行中”的早期摘要。
- 此前DEC-071：一次verify:full整体退出0，120文件514前端/91Rust通过，4公开探针默认忽略；30项初始定向、无终端代理变量的封面前后对照/本曲真实字段原生查询、两类备份新原因/版本往返通过。Windows候选/桌面更新详见PROJECT_STATE，实际失败封面作品未给、播放器同步仍需自然复验。
- 此前跨层整批验证DEC-070：一次verify:full整体退出0（119文件505前端、88可执行Rust、3公开探针默认忽略）；末尾21前端/13Rust定向及verify:ui通过，不重复全量。实际Rust本曲QQ匿名HTTPS探针通过、两类备份新增来源/校准往返通过。Windows候选与桌面更新详见PROJECT_STATE；真实播放器同步仍需体验。
- 此前跨层整批验证DEC-069：一次Windows verify:full整体退出0，118文件497/497前端、83/83可执行Rust（当时1只读QQ探针忽略），TypeScript/lint/Web build通过。末尾重试取消/私密命中与UI清理3文件21/21定向、verify:ui退出0，不重复无关全量；另手动运行新增原生LRCLIB公开探针成功，默认门禁不依赖外网。完整/共享备份歌词、校准和经历册往返通过。既有act、分包/LNK4098提示保留，用户现场版歌词覆盖不由公开样本替代。
- 后续体验候选按风险做少量定向或UI静态检查，遵循持续偏好构建WindowsRelease/NSIS并更新桌面运行版；不因构建而自动扩大门禁或登记正式发布。当前产物哈希只在PROJECT_STATE的最新检查点记录，避免本文件重复保留过期哈希。
- 真实265广播/重连、语音、WebView2、多屏/DPI与最终艺术观感仍需自然体验，浏览器模拟不替代设备验收。
- 历史版本的详细测试、安装包和哈希证据见 `docs/*验收与发布说明.md`、CHANGELOG 与归档文件。
