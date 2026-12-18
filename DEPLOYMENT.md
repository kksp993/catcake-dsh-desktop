# CatCake DSH v0.1.0 · Windows 源码部署

[项目首页](README.md) · [公共环境](#install) · [已有服务](#provider) · [Basalt](#basalt) · [Strata](#strata) · [扩展](#tools) · [验收](#verify) · [更新](#update) · [排错](#faq)

**先跑通文字对话，再逐项打开工具。** 桌面端负责窗口、会话和进程管理；每轮任务由 Node.js 运行 DSH，按配置连接模型和工具。Python 负责文档和媒体等 MCP 服务，不是桌面启动器。仓库中不含预配置的账号、模型、虚拟环境或安装包。

下文使用 Windows x64 和 PowerShell。除特别说明外，在**含 `Start-CatCake-DSH.cmd` 的仓库根目录**执行，按顺序逐条运行；某一步报错先停下，修复后再继续。不要以管理员身份运行助手。上游桌宠的 macOS、iOS 教程不适用于本版 DSH。

<a id="install"></a>
## 1. 公共环境：两种模型路线都要装

### 1.1 准备工具和源码

安装 [Git for Windows](https://git-scm.com/downloads/win)、[Node.js](https://nodejs.org/)（建议 x64 24.24.0，含 npm；DSH 要求 `^24.22.3 || >=26.13.1`）和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。用 uv 管理 Python 3.12。浏览器工具使用 Microsoft Edge。安装后新开 PowerShell：

```powershell
git --version
node -v
npm.cmd -v
uv --version
uv python install 3.12
```

从本项目的发布分支获取源码，不要克隆原版桌宠或 DSH 上游来替代。若已下载并解压源码，直接进入根目录，跳过克隆命令。

```powershell
$repo = Read-Host '粘贴 CatCake DSH 仓库的 HTTPS 克隆地址'
git clone --single-branch --branch release/v0.1.0 --no-tags $repo CatCake-DSH
Set-Location .\CatCake-DSH
Test-Path .\Start-CatCake-DSH.cmd
```

最后一项应为 `True`。建议放在本机可写、路径较短且不自动同步的目录。不要拆开 `catcake`、`runtime` 和 `services`。首次安装需要能访问相关软件源；模型下载另计。

### 1.2 分别安装 Electron 与 DSH

```powershell
npm.cmd --prefix .\catcake\desktop ci --include=dev
npm.cmd --prefix .\runtime\qwen4-agent-harness ci --omit=dev --include=optional
```

两个目录各有独立的 `package-lock.json`。第一条安装源码启动所需的 Electron 开发依赖。第二条安装 DSH、搜索和浏览器 MCP 等，无需全局安装 DSH。项目将 `@deepseek-ai/dsh`、`@deepseek-ai/dsh-app-boot`、`@deepseek-ai/dsh-tools` 三个直接依赖固定为 `0.3.0-rc.3`，`@deepseek-ai/dsh-llm` 为间接依赖。本次核对时，npm `latest` 和 `next`、Windows stable 与 GitHub 标签均指向该版本。

Windows x64 上，桌面端和 `dsh.cmd` 默认优先使用随 harness 安装的 `node-win-x64`，不修改系统 Node。若可选包未安装，需保证 PATH 中的 Node 满足上述要求。使用旧版系统 Node 执行 npm 时可能提示 `EBADENGINE`；如安装失败，请更新系统 Node 后重试。可用下面的命令核对项目运行时，预期分别为 `v24.24.0` 和 `0.3.0-rc.3`：

```powershell
$modules = '.\runtime\qwen4-agent-harness\node_modules'
& "$modules\node-win-x64\bin\node.exe" --version
& "$modules\node-win-x64\bin\node.exe" "$modules\@deepseek-ai\dsh\lib\bin.js" --version
```

```powershell
if (!(Test-Path .\catcake\desktop\node_modules\electron\dist\electron.exe)) {
    node .\catcake\desktop\node_modules\electron\install.js
}
Test-Path .\catcake\desktop\node_modules\electron\dist\electron.exe
Test-Path .\runtime\qwen4-agent-harness\node_modules\@deepseek-ai\dsh\lib\bin.js
```

两项都应为 `True`。如果 Electron 的 npm 包存在但安装脚本失败，先检查软件源、代理和下载权限，不要从未知网站单独下载可执行文件。

**猫糕内的电脑操控（Windows x64）**：普通桌面对话默认启用 `cua-windows`，沿用当前聊天窗口、会话和已选模型。无需另装或启动 DSH Desktop，也无需准备安装包、SDK 或自行构建。

源码随附 `runtime/qwen4-agent-harness/catcake-cua-win32-x64-0.3.0-rc.3.tgz`。在 harness 中执行 `npm ci --include=optional` 会按锁文件校验该包，自动安装到 `node_modules/catcake-cua-win32-x64/`。本节安装命令加了 `--omit=dev`，可跳过 7zip、esbuild 等构建工具。

同一安装命令还会校验并安装 `catcake-uia-win32-x64-0.3.0-rc.3.tgz`。这是猫糕从同版 DSH 源码构建的 Windows 辅助程序，不是官方签名二进制。通过官方 `helperPath` 接入，针对 Chromium 文档在单次读取内批量获取控件，不跨请求复用旧树。缺包、版本不符或启动前设置 `CATCAKE_CUA_BATCH_READS=0` 时使用原版。批量预取可能超过返回的节点数，特别大的文档可对照原版测试。

实测中，官方虚拟指针进程在项目目录中启动，猫糕的 Electron 聊天窗口显示了 `app-cast` 实时视频帧。预览需要可用的 GPU，仅显示当前会话获准访问的窗口，可拖动、缩放或关闭，不会自动向模型发送视频。隐藏聊天窗口、切换会话或任务结束时，预览停止。即使缺少组件或 GPU 不可用，基础电脑操控仍可使用。

非桌面入口、QQ 私密查询和 H3 专项任务均不启用 CUA。「设置 → 电脑操控」中的开关下一轮生效，不替你授权。要立即中断任务，点聊天中的「停止」。

想继续使用自己的鼠标：保持「Windows 应用」开启，关闭「允许申请系统鼠标和键盘」。DSH 仍可使用窗口消息、UI Automation 控件操作和按需截图。Windows 下的 `typeText`、`paste` 和 `scroll` 可能隐式使用系统输入，`catcake-cua.mjs` 仍在 DSH 派发前补查权限；上游统一授权后可删除这段适配。窗口消息并非所有软件都响应，应用启动、弹窗或激活仍可能改变焦点。

内嵌聊天的进度显示「点击」只表示已提交请求，需回读控件状态或查看新截图，才能确认操作结果。OpenCLI 站点检索和隔离 Edge 都不提供对已登录浏览器的完整控制；文档 MCP 处理文件，不是 Office 加载项。这些工具不会安装 ChatGPT 扩展。

模型可以查找应用；启动、读取、截图或控制未授权应用时，需在桌面确认。应用授权只给当前 DSH 会话，续聊或重启可能沿用，关闭工具不会撤销已有授权；需要重新询问时请新建对话。每轮需要使用系统鼠标或键盘时，都须另行确认。工具结果和截图可能进入 DSH 会话记录并发给所选模型；处理隐私内容时请用可信的本地模型。截图需要模型支持图片输入。

首次可用无敏感内容的测试应用试用，例如「用电脑操作打开计算器，算出 27 × 36，读取显示结果后停止」。确认框默认拒绝，请核对应用和模型后再允许。自动化验收见 [Windows CUA 测试](test/README.md#windows-cua)。

**可选：Open Skydive 单应用 MCP（Windows x64，默认关闭）**。使用 [Anil-matcha/open-skydive v0.1.3](https://github.com/Anil-matcha/open-skydive/releases/tag/v0.1.3) 的 `OpenSkydive-windows-x64.msi`。下载后用 `Get-FileHash` 核对 SHA256 为 `7fbf5d7600d1deca91ffb23b2d4436258bc81cc536190e7d2194d18cc02d993a`。可安装到默认的 `%ProgramFiles%\OpenSkydive`，也可在仓库根目录将已校验的包展开到项目本地（优先使用，不随 Git 分发）：

```powershell
$package = (Resolve-Path "$HOME\Downloads\OpenSkydive-windows-x64.msi").Path
if ((Get-FileHash $package).Hash -ne '7fbf5d7600d1deca91ffb23b2d4436258bc81cc536190e7d2194d18cc02d993a') { throw 'SHA256 mismatch' }
Start-Process msiexec.exe -Wait -ArgumentList "/a `"$package`" /qn TARGETDIR=`"$PWD\.local\openskydive`""
```

1. 重启猫糕或刷新工具清单，在「模型与设置 → 电脑操控 → 独立工具」开启 Open Skydive。使用支持图片输入的模型，不需要再配一套模型或单独启动 `serve`。
2. 打开一个不含隐私数据的记事本窗口，保持可见。发送 `/skydive notepad 读取窗口中的文字，不要修改`。格式是 `/skydive 进程名 任务`，进程名可带 `.exe`，只支持英文字母、数字、点、下划线和连字符。也可用 `/openskydive`。每轮都要写前缀和目标，不携带附件、引用或上一轮会话。普通消息仍走原工具配置。
3. 核对确认框，截图和控件文字会交给当前模型。后台操作按批确认，每批最多 5 条。优先按控件编号操作；坐标点击的成功回执不代表按钮生效，请核对回读结果。没有窗口、工具启动失败或权限被拒时，不会切换到全屏或其他工具。中断请在聊天点「停止」，或在原生客户端采集期间连按两次 Esc。

DSH 官方 stdio MCP 客户端只加载上游 `observe`、`act`、`stop`。`openskydive/private_mcp.py` 让上游 MCP 使用本轮独立的 Windows `--private` 后台会话，避免 v0.1.3 无任务即退出和默认断线全屏采集。上游支持常驻单应用、断线拒绝的 MCP 后可移除该适配。不启用语音、Drive 或独立模型规划。可用 `node test/computer-use.test.cjs --skydive-smoke` 在临时 WinForms 窗口和本地模拟模型上验收；不代表第三方应用、不同 DPI 或真实模型都已验证。

**可选：Slipwing 后台工具（Windows x64，默认关闭）**。在仓库根目录执行以下命令，按独立锁文件安装 `0.5.1`，不改变 DSH 的依赖。请保留 `--ignore-scripts`，避免给其他 Agent 安装技能；无需全局安装或执行 `slipwing setup`。

```powershell
npm.cmd ci --prefix runtime/qwen4-agent-harness/slipwing --ignore-scripts --no-audit --no-fund
```

重新打开「模型与设置 → 电脑操控 → 独立工具」，开启 Slipwing，下一轮普通桌面对话生效。它使用 DSH 官方 MCP 客户端，独立于 Windows 应用开关，不是 CUA 的自动回退。可先要求「只读取 Slipwing 的使用指南，不执行脚本」。运行脚本会逐次弹窗，**脚本具有本机 Node.js 权限，不受 DSH 应用授权或键鼠开关约束**；看不懂或不信任时请拒绝。版本、开放范围、已知问题和复测步骤见 [电脑操控维护记录](runtime/qwen4-agent-harness/COMPUTER-USE.md)。

<a id="build-cua"></a>
<details>
<summary>仅维护者：升级 DSH 或修改 <code>dsh-chat-preload.cjs</code> 后重建 CUA 包</summary>

`0.3.0-rc.3` 的构建输入：

- [官方 Windows x64 签名安装包](https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.3-win-x64.exe)。
- [官方源码仓库](https://github.com/deepseek-ai/deepseek-harness)中标签 `dsh-v0.3.0-rc.3` 的干净检出（提交 `181d6850adc0aee018af2e4d66def7f42f23e3be`）。

在仓库根目录执行。`build:cua` 离线比对安装包的 SHA-512 和源码提交，生成 harness 下的 `.tgz`，不运行安装器。最后一条命令同步锁文件；升级时请替换版本号。

```powershell
npm.cmd --prefix runtime/qwen4-agent-harness ci --include=dev --include=optional
$installer = Read-Host '输入安装包文件的绝对路径'
$source = Read-Host '输入同版 DSH 源码根目录的绝对路径'
npm.cmd --prefix runtime/qwen4-agent-harness run build:cua -- "$installer" "$source"
npm --prefix runtime/qwen4-agent-harness install --save-optional --include=optional ./runtime/qwen4-agent-harness/catcake-cua-win32-x64-0.3.0-rc.3.tgz
```

升级 DSH 或修改 `ControlViewNavigation.cs` 后另行重建 UIA 包。需要 Windows x64、.NET 10 SDK 和 NuGet。`build:uia` 导出指定提交，在临时目录通过 `cua-uia.targets` 绑定控件导航，使用修复版 `System.Text.Json` 11.0.1 并校验依赖图。升级前核对新的 `Accessibility.cs`、依赖锁和编译绑定；上游原生支持批量导航后可移除这个包和适配。仅更新投屏界面不用重建 UIA 包。

```powershell
npm.cmd --prefix runtime/qwen4-agent-harness run build:uia -- "$source"
npm.cmd --prefix runtime/qwen4-agent-harness install --save-optional --include=optional ./runtime/qwen4-agent-harness/catcake-uia-win32-x64-0.3.0-rc.3.tgz
```

只发布项目代码（含锁文件）和两个锁定的 `.tgz`。不分发安装包，也不要打包整个本地 harness，其中可能含凭据和会话。

</details>

### 1.3 安装 Python 工作环境

```powershell
$harness = '.\runtime\qwen4-agent-harness'
$workPython = "$harness\.venv-work\Scripts\python.exe"
uv venv --python 3.12 "$harness\.venv-work"
uv pip install --python $workPython -r .\requirements.txt
uv pip check --python $workPython
& $workPython -c "from mcp.server.mcpserver import MCPServer; import markitdown, openpyxl, cryptography, qrcode; print('Work tools OK')"
```

`uv venv` 只需在环境不存在时执行。桌面按固定位置寻找 `.venv-work\Scripts\python.exe`，不用激活环境。根目录 [requirements.txt](requirements.txt) 引用 [工作工具](runtime/qwen4-agent-harness/requirements-work.txt) 和 [凭据模块](runtime/qwen4-agent-harness/requirements-vault.txt) 两份直接依赖。媒体模块会导入凭据代理，即使不登录也需要 `cryptography`。安装依赖不会登录账号。间接依赖由 uv 解析。

**接下来只选一条路线。** 如果已有兼容服务，走第 2 节；如果在本机部署 Qwen4，走第 3 节。社区工具使用不同版本的 MCP，见第 5 节，不要混装。

<a id="provider"></a>
## 2. 使用已有 API 或自管模型服务

不安装 CUDA、Basalt 和本地权重也可以走这条路线。准备好服务商文档中的 **协议、Base URL、模型 ID、认证方式**，以及模型实际支持的上下文和工具能力。远程请求可能收费并传输对话内容。

第一次可以只打开桌面和聊天，不带 `--manage-model`，避免默认尝试启动本地 Basalt。若已有实例，先通过托盘完全退出；否则会复用旧进程及其环境变量。

```powershell
Remove-Item Env:DSH_DESKTOP_NODE -ErrorAction SilentlyContinue # 使用项目默认 Node
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& .\catcake\desktop\node_modules\electron\dist\electron.exe .\catcake\desktop --chat
```

1. 进入聊天窗口 **设置 → 模型接入与 JSON 配置… → + 添加接入方**。不要直接修改内置本地模型的地址。
2. 根据服务端选择 `openai-completions`（Chat Completions）、`openai-responses`、`anthropic-messages` 或 `google-generative-ai`。如果服务只支持 Chat Completions，不能沿用新增卡片预填的 Responses。
3. 输入基础地址和实际的 API 模型名。例如某个兼容服务的请求路径是 `https://model.example.invalid/v1/chat/completions`，则基础地址通常为 `https://model.example.invalid/v1`。这是不可访问的示例，不是可用服务；请换成自己的地址。不要把密钥拼在 URL 里。
4. 推荐「环境变量」认证。在启动程序前通过系统用户环境或可信密钥管理器设置变量，例如 `CATCAKE_MODEL_KEY`，界面中只填变量名。修改后请重新打开终端并完全重启助手。直接填 Key 可能将明文写入本机配置；「无认证」仅用于可信且确实无需认证的本机服务。
5. 启用接入方与模型。按服务实际能力设置上下文、思考和图片选项，选择 **保存并应用配置**，再点模型卡片上的 **设为当前**。确认聊天窗口显示了目标模型。
6. 新建对话，发送「请只回复 OK，不调用工具」。成功后再做[文件任务](README.md)。下次可使用根目录启动器；自定义接入方由外部服务自行管理。若要切回托管模型，请用正常启动器完全重启。

<a id="basalt"></a>
## 3. 在本机部署 Basalt + Qwen4

先按 [Basalt](https://github.com/jesdga95/basalt) 的硬件要求确认 NVIDIA 显卡、驱动、CUDA 13 运行库和内存条件。预留模型约 34.4 GB、运行时、依赖、缓存及工作文件的空间。模型文件大小不等于显存最低要求；上下文越长，资源压力通常越大。不确定硬件是否适配时，优先用第 2 节。

### 3.1 安装引擎，不下载权重

安装 [GitHub CLI](https://cli.github.com/) 并确认有权限下载公开 Release，或从 [Basalt v0.7.1](https://github.com/jesdga95/basalt/releases/tag/v0.7.1) 获取 `basalt-v0.7.1-windows-x64.zip`，原名放入 `runtime\engines\basalt`。准备可信的 CUDA 13 DLL 所在目录（不是安装包目录）：

```powershell
nvidia-smi
$cudaBin = Read-Host '输入直接包含 CUDA 13 DLL 的目录路径（不要带引号）'
foreach ($library in 'cudart64_13.dll','cublas64_13.dll','cublasLt64_13.dll') {
    if (!(Test-Path (Join-Path $cudaBin $library))) { throw "缺少 $library" }
}
uv run --python 3.12 python .\runtime\engines\basalt\setup_runtime.py --cuda-bin $cudaBin
```

[安装脚本](runtime/engines/basalt/setup_runtime.py) 在缺少压缩包时调用 `gh release download`，核对固定 SHA-256 后解压、复制 DLL、建立引擎自己的 Python 环境并执行 `--list-flags`。成功后生成本机的 `runtime-install.json`，不要复制其他电脑的清单。

### 3.2 下载并校验权重

先阅读 [模型页面](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt) 的条款。**只有同意并确认流量和空间足够后**才运行：

```powershell
uv run --python 3.12 --with httpx python .\runtime\engines\basalt\download_model.py --confirm-34gb-download
powershell.exe -NoProfile -File .\runtime\engines\basalt\Start-Engine.ps1 -CheckOnly
```

[下载器](runtime/engines/basalt/download_model.py) 固定模型修订和 SHA-256，目标为 `runtime\engines\basalt\models\Qwen4-35B-A3B-NVFP4.basalt`。中断后可重跑同一命令续传，不要与其他下载脚本同时写入。校验不通过时不要改名强行使用。`-CheckOnly` 只核对启动参数和文件状态，确认输出中 `Model downloaded` 为真，尚未证明能推理。

### 3.3 启动与检查

```powershell
.\Start-CatCake-DSH.cmd
```

确认选择内置 Basalt。等待服务初始化后在另一窗口运行：

```powershell
Invoke-RestMethod http://127.0.0.1:18180/health
```

默认模型别名 `qwen4-local`，API 根地址 `http://127.0.0.1:18180/v1`。服务就绪后，第一条消息才触发权重加载；以实际生成回复为准。默认上下文 131072，资源不足时先减小上下文和并发。桌面托管的空闲卸载默认 10 分钟；单独启动的引擎遵循[自身配置](runtime/engines/basalt/basalt-config.json)。停止桌面不会主动关闭兼容的外部服务。不要把本地无认证端口开放给局域网或公网。

<a id="strata"></a>
## 4. 可选：接入已经部署的 Strata Q8

仓库提供[启动配置](runtime/engines/strata/strata-compact-ple-q8.json)和 [Compact 下载器](runtime/engines/strata/download_compact.py)，**不是完整的 Strata 安装包**。请从可信渠道准备相互兼容的引擎、控制器、分词器和模型。默认目录 `runtime\engines\strata` 至少要有：

```text
control/python/python.exe
control/strata.py
engine/strata-q4-lite.exe
prepared/tokenizer/vocab.json
models/Qwen4-35B-A3B-Compact.strata
models/Qwen4-35B-A3B-PLE-Q8_0.gguf
```

还需保留分词器、引擎与控制器的配套文件。`models/Qwen4-35B-A3B-MTP.strata` 用于可选推测解码。单独运行 `uv run --python 3.12 --with requests python .\runtime\engines\strata\download_compact.py` 会直接下载约 11.5 GB 的 Compact 文件，不提供 PLE、MTP 或控制器；请为分片及合并结果预留额外空间。缺少其余组件时请不要仅为试用而下载。

准备好后重启桌面，在模型配置中选用检测到的 Strata 预设，检查 `http://127.0.0.1:18181/health`。不要用两个托管引擎同时抢占同一块 GPU。若已有独立 OpenAI 兼容服务，也可按第 2 节接入，不通过桌面管理进程。

<a id="tools"></a>
## 5. 可选工具与客户端

**科研文献助手。** 在「技能 → 信息调研」中默认启用，无需另装依赖。整理已有题录可直接粘贴内容；检索新论文时需要联网。默认使用 GB/T 7714 数字顺序编码制，需要 `.bib` 时请明确说「生成 BibTeX」。两种格式均不输出 DOI。

**搜索和浏览器。** 默认公开检索包含 Bing、DuckDuckGo 和 Exa 公共索引，查询会联网。浏览器工具使用 Playwright MCP 与隔离的无头 Edge。登录态浏览器连接器是另一项授权。公开索引结果不是实时登录数据。详见[工作扩展](runtime/qwen4-agent-harness/WORK-PLUGINS.md)。

更新后完全退出桌面端再启动，无需删除会话或安装 Web Search Pro。`web` 配置的 `searchProvider: ddg` 指 Union Search 的注册名，`fetchProvider: http` 指 DSH 官方读取器。若自行覆盖过这两个字段，请检查是否仍指向未注册的服务。`web_fetch` 会预检公网地址；`advance_fetch` 使用独立的 15 秒请求时限。同一轮中，读取超时或受限后，换片段或输出长度不会让同一工具重复请求该地址。遇到已识别的安全验证页会提示未取得正文并跳过等待，不会自动切到个人浏览器。

`web_search` 和 `multi_search` 的 Bing、DuckDuckGo、DuckDuckGo Lite、360 公共抓取使用临时 Worker。Union Search 0.41.81 在取消后仍可能重试，因此每条查询在正常结束、提前截断（`cutoff`）、超时或停止时都会回收 Worker，避免拖延 DSH 退出。上游能在取消时终止请求和后续重试后，可移除此适配。无需更改超时设置或重装依赖。

在仓库根目录用兼容版本的 Node 执行 `node test/verify-web-search.mjs`，可在临时 `DSH_HOME` 核对默认提供方注册；加 `--live` 会向外部服务发送公开测试词并读取 example.com，不验证个人配置、登录态或具体站点能否通过验证。

**SearXNG。** 启动器会尝试检查本机 `127.0.0.1:18754/config`，缺失时的警告不阻止聊天。默认检索不要求它。若自行部署，[启动脚本](services/searxng/start-searxng.py) 预期 `services\searxng` 下有 `.searxng-venv`（含 Waitress 和对应 SearXNG 依赖）、`searxng-runtime\searxng-searxng-4101794` 源码和私有 `searxng-settings.yml`。实例名设为 `Local SearXNG`，启用 JSON 搜索格式。以上不随仓库分发。启动成功不代表已进入默认检索路由。

**社区读工具。** 需要 Git 访问锁定的第三方源码。使用独立环境，不能将 MCP 1.x 安装到上面的 MCP 2.x 环境中：

```powershell
$community = '.\runtime\qwen4-agent-harness\runtime\community-mcp'
uv venv --python 3.12 $community
uv pip install --python "$community\Scripts\python.exe" -r .\runtime\qwen4-agent-harness\requirements-community.txt
& "$community\Scripts\python.exe" -B .\test\verify_community_tools.py
```

**媒体。** 安装 [FFmpeg](https://ffmpeg.org/download.html)，把含 `ffmpeg.exe` 和 `ffprobe.exe` 的目录加入 PATH，重开终端执行 `Get-Command ffmpeg,ffprobe`。转写需要同一账户下的 faster-whisper `base` 缓存。允许联网下载模型时，可在桌面程序外预取一次：

```powershell
& .\runtime\qwen4-agent-harness\.venv-work\Scripts\python.exe -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8')"
```

日常转写只读本地缓存。[H3 视频生成](catcake/README-DSH.md) 另需可信 ComfyUI 便携环境、模型和配套工作流，在启动前设置 `CATCAKE_H3_ROOT`，留空端口 8189。渲染需确认；GPU 0 至少 14500 MiB 可用显存是该流程的一项检查，不是普通聊天的最低要求。

**授权和移动端。** [Android 构建与配对](catcake/mobile/README.md) 使用 Tailscale；[好友联机](SOCIAL-GUIDE.md) 单独使用 Supabase。两者都不是桌面聊天的前提。按需阅读 [B 站登录](runtime/qwen4-agent-harness/CREDENTIAL-VAULT.md) 和 [QQ 快照](PRIVACY.md#qq)。连接器卡片不代表相应 CLI、账号或外部服务已经安装。独立 [QQ SQL MCP](qq-sql-mcp/README.md) 另需 Node.js ≥ 24.17.0 和 `npm.cmd --prefix .\qq-sql-mcp ci`，普通聊天不需要它。

**命令行。** 已有本地 Basalt 服务时，在仓库根目录执行下方命令。它与桌面有独立的会话入口，不自动使用桌面的外部模型配置。详见 [CLI 参数](runtime/qwen4-agent-harness/README.md)。

```powershell
.\runtime\qwen4-agent-harness\dsh.cmd --basic "只回复 OK"
```

<a id="verify"></a>
## 6. 分层验收

1. **桌面**：双击桌宠打开聊天；右键设置页显示 v0.1.0。侧栏和桌面是同一只猫猫糕，不能同时出现。聊天显示时只在侧栏互动，桌面和贴边标签都应隐藏；关闭或普通最小化聊天后应恢复桌宠或原贴边位置。再双击应回到原会话。最小化到托盘时两处都不显示。
2. **模型**：先用无敏感内容的短问题验证回复，再用首页的 CSV 任务核对文件和计算结果。只需要 API 时无需检查本地引擎端口。
3. **任务**：在工具执行时收起聊天，稍后检查结果。免打扰、隐藏桌宠或最小化到托盘可能抑制完成提醒。「停止」只终止当前任务，不会撤销已完成的操作。
4. **可选回归**：按 [测试说明](test/README.md) 选择用例。可先运行 `node --test test/mobile-bridge.test.cjs test/parallel-web-search.test.mjs`。真实联网、GPU、账号、手机安装及 QQ 验收不是首次启动步骤。

<a id="update"></a>
## 7. 更新与回退

先结束任务、停止手机共享并从托盘完全退出。按[本地数据清单](PRIVACY.md)备份必要配置、会话和工作文件，备份不要放进仓库。源码版不检查原版桌宠的更新，两个项目的版本号不可直接比较。

同一发布分支有修订时，先用 `git status --short --branch` 核对分支和本地修改，无需保留的改动也应自行确认。工作区干净且跟踪的确是本项目发布分支时，才用 `git pull --ff-only`。跨版本或使用 ZIP 时建议部署到新目录，按新版本说明重装依赖，确认可用前保留旧目录。不要混用两个版本的虚拟环境，也不要用清理整个仓库的命令更新。

更新后重新执行两个 `npm ci` 和主环境的 `uv pip install`，选装组件按需更新。升级 DSH 后请确认旧实例已从托盘完全退出，再启动猫糕；仅关闭聊天窗口不会重启。无需重新下载校验通过且版本相符的模型。回退时先退出新版，再从旧目录启动；不同目录仍可能共用 `%APPDATA%\CatCakeDSH`，配置格式改变时使用对应备份。

<a id="faq"></a>
## 8. 常见问题

- **双击没反应？** 在 PowerShell 运行 `.\Start-CatCake-DSH.cmd` 查看错误，检查托盘是否已有实例、`Get-Command node.exe` 和第 1 节两个文件检查。启动器输出 PID 只表示发出了启动请求。
- **没有安装 Basalt，首次打开报本机模型错误？** 先完全退出，用第 2 节不带 `--manage-model` 的方式配置外部模型，不要为消除提示盲目下载权重。
- **401、404 或有文字但工具失败？** 检查环境变量是否在启动桌面前生效、基础地址是否重复 `/v1`、协议和模型 ID 是否正确。再确认服务支持相应工具调用，检查 `.venv-work` 导入结果。
- **本地服务端口被占用？** 用 `Get-NetTCPConnection -LocalPort 18180 -State Listen` 查看占用情况。检查服务类型、模型和上下文，不要强行终止未知进程。Strata 改查 18181。
- **第一次回复慢或显存不足？** 查看加载与预填充状态，减小上下文，关闭其他占用显存的任务。检查 `%APPDATA%\CatCakeDSH\dsh` 下的 `qwen4-engine.log` 或 `strata-q8-engine.log`，分享前手动脱敏。
- **手机离线？** 电脑不能休眠，桌面程序和 Tailscale 必须在线。核对访问范围、设备授权和 HTTPS 8443，单会话模式下切换电脑会话可能暂停共享。
