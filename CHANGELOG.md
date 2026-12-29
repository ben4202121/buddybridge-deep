# 更新日志 / Changelog

## 0.4.0 (2026-12-29)

### 变更 / Changed

- **一键配置改成 bundle 式 profile，适配 dsh ≥ 0.2（旧流程在 0.2+ 上必然失败）。**
  - `@deepseek-ai/dsh-acp-demo` 停更在 0.1.x：它的 `node_modules` 里没有 `dsh-llm-deepseek` / `dsh-fs-sandbox`，
    loader 整棵树加载失败 → 进程退出码 1；且它的依赖里没有 `dsh-tool-fs`，跑起来也没有任何文件工具。
  - 现在 profile 只写两个文件：`package.json`（`bundles: [dsh-base, dsh-acp-app]`）+ `cordis.patch.yml`（只覆盖 ACP 的 provider/model），
    启动命令固定为 `dsh --profile acp`。
  - 去掉 demo 版本探测、`pnpm-workspace.yaml`、`pnpm install`、koffi 编译、手写 `cordis.yml` 这一整套；不再需要 pnpm。
  - 新增版本闸门：dsh < 0.2 或版本不可解析时直接报 `DSH_TOO_OLD` 并提示升级，不再写出半套配置。
  - 新增装配验证：写完配置后跑 `dsh --profile acp --dump-config`，树里必须同时出现 `@deepseek-ai/dsh-acp-app`
    与 `dsh-tool-fs`，否则报 `PROFILE_INVALID`（提前挡住"连上了但没有文件工具"）。

- **The one-click setup now writes a bundle-based profile, for dsh ≥ 0.2.**
  - `@deepseek-ai/dsh-acp-demo` stopped at 0.1.x: its dependency tree lacks `dsh-llm-deepseek` / `dsh-fs-sandbox`
    (loader fails → exit code 1) and lacks `dsh-tool-fs` entirely (no file tools even if it boots).
  - The profile now holds exactly `package.json` (`bundles: [dsh-base, dsh-acp-app]`) and `cordis.patch.yml`
    (ACP provider/model only); the start command is `dsh --profile acp`.
  - Dropped demo-version probing, `pnpm-workspace.yaml`, `pnpm install`, koffi compilation and the hand-written
    `cordis.yml`. pnpm is no longer required.
  - Added a version gate: dsh < 0.2 or unparseable version fails with `DSH_TOO_OLD` before anything is written.
  - Added a composition check: `dsh --profile acp --dump-config` must contain both `@deepseek-ai/dsh-acp-app`
    and `dsh-tool-fs`, otherwise `PROFILE_INVALID`.

### 测试 / Tests

- `tests/setup.test.ts` 重写为 bundle 式断言：版本闸门、两个 profile 文件内容、dump-config 校验、
  `PROFILE_INVALID` / `DSH_TOO_OLD` / `WRITE_FAILED` 分支。
- Rewrote `tests/setup.test.ts`: version gate, both profile files, dump-config verification and the
  `PROFILE_INVALID` / `DSH_TOO_OLD` / `WRITE_FAILED` branches.

## 0.3.1 (2026-09-25)

### 新增 / Added

- **会话拥有文件访问能力，AI 可读写与搜索知识库。**
  - `buildCordisYml` 新增三个内置工具插件 —— `subprocess`、`tool-fs`（读 / 写 / 编辑）、`tool-fs-search`（glob / grep），并按顺序排在 `acp-demo` 之前。
  - 修复文件 / 命令工具此前一律返回 `unknown tool`、导致无法管理 llmwiki 知识库的问题。
  - 无需修改 `package.json`，也无需额外安装（由 DSH 扁平 fallback 目录解析）。
- **Sessions now have file access, so the AI can read, write, and search the knowledge base.**
  - `buildCordisYml` mounts three in-box tool plugins — `subprocess`, `tool-fs` (read/write/edit), and `tool-fs-search` (glob/grep) — ordered before `acp-demo`.
  - Fixes file/command tools previously returning `unknown tool`, which blocked managing the llmwiki vault.
  - No `package.json` change or extra install needed (resolved via DSH's flat fallback directory).

### 修复 / Fixed

- **修复 GitHub Actions 发布与 CI 流程，使 0.3.x 能正常发布并通过审查。**
  - Release 流程补上 `contents: write` 权限，修复「Create Release」步骤失败。
  - 修复 `resolveShimTarget` 的反斜杠路径归一化，以及多个 Windows 专属测试缺少跨平台守卫的问题，使 CI「80% 覆盖率」门禁在 Linux 上通过。
- **Fixed GitHub Actions release and CI workflows so the release publishes and passes review.**
  - Added `contents: write` permission to fix the "Create Release" step failure.
  - Fixed `resolveShimTarget` backslash normalization and added cross-platform guards for Windows-only tests so the CI 80% coverage gate passes on Linux.

### 测试 / Tests

- 新增单测，断言新条目存在且排在 `acp-demo` 之前；真机清单见 `测试清单-读知识库-v1.1-2026-09-23.md`。
- New unit test asserting the entries exist and precede `acp-demo`; see the real-machine checklist.

## 0.2.0 (2026-08-29)

- 首个 ACP 桥接版本：流式回复、思考块、工具调用、会话管理、断链自愈、权限弹窗、双语 UI、一键后端配置。
- Initial ACP bridge release: streaming, thinking blocks, tool calls, session management, auto-reconnect, permission modal, bilingual UI, one-click backend setup.