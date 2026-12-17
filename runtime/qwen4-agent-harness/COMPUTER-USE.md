# Windows 电脑操控：上游版本与升级记录

基线日期：2026-12-17。只在项目负责人明确要求时升级，不跟随 `latest` 或 `next` 自动更新。

## 当前基线

- 主框架、Windows CUA、投屏与动画：[DSH `0.3.0-rc.3`](https://github.com/deepseek-ai/deepseek-harness/tree/181d6850adc0aee018af2e4d66def7f42f23e3be)，项目 Node.js `24.24.0`。`@deepseek-ai/dsh`、`@deepseek-ai/dsh-cua-windows`、`catcake-cua-win32-x64` 和 `catcake-uia-win32-x64` 必须对齐。Windows 包的 npm `latest` 曾落后于主包，不能分别按标签升级。
- 附加工具：[Slipwing `0.5.1`](https://github.com/narmi924/slipwing/releases/tag/v0.5.1)（[源码](https://github.com/narmi924/slipwing/tree/3c672d71508dd1c5ce893147363ffc76e4f2f00d)，Windows，Node.js ≥ 22.13）。只通过官方 `slipwing mcp` 接入，不代替 DSH，不把一个工具失败或被拒当作切换另一个工具的授权。
- 维护原则：先在同版本、无猫糕补丁的上游环境复现。只做小范围、可删除的接入适配；如需改上游源码、重写执行器、放宽权限或同时绕过多个问题，先报告复现条件、影响和可选方案，由项目负责人决定。

## Slipwing：可选工具，不是第二套 Agent

在仓库根目录运行 `npm.cmd ci --prefix runtime/qwen4-agent-harness/slipwing --ignore-scripts --no-audit --no-fund`。独立的 [依赖清单](slipwing/package.json) 和 [锁文件](slipwing/package-lock.json) 固定 npm 版本和校验值，不执行给其他 Agent 注册技能的 `postinstall`。不需要全局安装、`setup` 或额外的常驻服务。重启猫糕，在「模型与设置 → 电脑操控 → 独立工具」开启，下一轮生效。默认关闭；不影响 DSH CUA 开关。

- [桌面适配](slipwing/desktop.mjs) 用官方 `@deepseek-ai/dsh-mcp-client` 和项目 Node 启动 stdio MCP。仅普通 Windows x64 桌面主会话开放 `mcp__slipwing__workflow_guide` 与 `mcp__slipwing__workflow_run`，手机、QQ 私密查询、H3 专项任务不接入。按任务隔离 `AGENT_DESKTOP_HOME` 和浏览器命名空间。
- 本次只接单次后台工作流，拒绝请求真实键鼠、最终提交授权、个人浏览器、保存例程或脱离运行的参数。不开放常驻监视或偏好管理。官方指南可能提到未开放的功能。脚本参数超过 2000 字符或含不可见格式符时直接拒绝，不截断展示。
- **后台模式不是代码沙箱。** `workflow_run` 在本机执行 JavaScript，参数限制不等于操作系统级隔离。逐次确认完整参数，不继承 DSH 应用或键鼠授权。不了解脚本时应拒绝。详见 [数据与权限](../../PRIVACY.md)。
- `0.5.1` 已复现的兼容问题：新目录首次通过 MCP 读窗口报 `PERM_DENIED: private file DACL grants an untrusted principal`。MCP 写脚本临时文件时先建了目录，原生 CLI 随后跳过私有权限初始化。连接前调用官方只读 `prefs` 令其在新目录初始化权限，不更改个人目录或放宽访问控制。上游 `mcp` 自行初始化后，去掉这次预调用，再用全新目录复测。
- 验收：`& .\runtime\qwen4-agent-harness\node_modules\node-win-x64\bin\node.exe .\test\computer-use.test.cjs --slipwing-smoke`。本次在关闭 DSH CUA 时，通过官方 MCP 读到临时 WinForms 窗口的按钮（关闭图片识别、未执行键鼠输入），并验证逐次许可、拒绝、禁止 `allow_input`、手机隔离和关闭开关。未在个人 Zotero、QQ、Office 或已登录浏览器实测，不代表已解决下述延迟。

## Zotero 10.0.10 / Windows x64：尚未解决的读取延迟

- 用 `subCallId` 配对 `tool/ptc-dispatch-start` 和 `tool/ptc-dispatch`，分别测量 `getApp` 和 `getState`。这是子调用耗时，不是纯 UIA 耗时，也不含模型预填。
- [上游选择逻辑](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua-windows/native/entry/DesktopWindows.cs) 对非路径 ID 仍扫描应用目录。DSH 支持跨调用保留应用和窗口对象；猫糕未另做句柄缓存。
- 用原版 `dsh --profile cua-mcp`、官方 npm helper、临时 `DSH_HOME` 和离线空库对照。读取时可能遇到 `STALE_SNAPSHOT`、`WINDOW_CHANGED`，截断结果不能代替完整控件树。尚未完成同窗口全量对照，不能判定延迟只由 DSH 或 Zotero 一方导致。
- [上游 UIA 遍历](https://github.com/deepseek-ai/deepseek-harness/blob/181d6850adc0aee018af2e4d66def7f42f23e3be/packages/computer-use/cua-windows/native/entry/Accessibility.cs) 逐个读取子元素和同级元素。猫糕的同版自编 helper 只为 Chromium 文档批量导航，不覆盖 Mozilla/Zotero；`CATCAKE_CUA_BATCH_READS=0` 仅切回官方 helper，**不会**停用其他猫糕适配。

## 下次升级验收

1. 先核对官方发布说明、Node 要求、授权行为和精确版本。DSH 升级先验 CLI、headless 新建/续聊/停止，再按 [部署说明](../../DEPLOYMENT.md#build-cua) 对齐 Windows 组件和锁文件。上游修复后验证能否移除快捷方式定位、隐式系统输入补查或批量导航适配。
2. 按 [Windows CUA 测试](../../test/README.md#windows-cua) 验收授权、拒绝、窗口变化、停止、投屏与桌面隔离。Zotero 仅用临时 profile 和合成库，同窗口对比原版与猫糕的重新选择和保留窗口，分开记录选择、读取及失败。目标为完整读取返回小于 1 秒；不以截断、超时、旧快照或 Electron 夹具代替。
3. Slipwing 独立核对发布包、安装脚本、MCP 工具清单和权限参数；用无敏感数据的夹具复测。升级完成后更新本文的版本、验证结果及仍未解决的问题。
