BUILD-ANDROID.md｜猫猫糕 Android 瘦客户端 v1（实测修订版）

对象：接手开发者、交付负责人、独立验收人。以下路径相对于 `catcake-dsh-desktop` 仓库根目录。验收报告仅在本地保留。

## 1. 交付目标与边界

用户在 Windows 猫猫糕打开会话 A，明确开启手机共享；在原有猫猫糕 Android App 的「电脑」页扫码并经桌面确认。手机能看见 A 的最近消息，通过移动网络和 Tailscale 续聊，看到电脑的实时回复、工具状态，回答模型追问、停止当前任务。锁屏、断网和退出手机应用不取消任务。两端最终看到同一条用户消息和同一条最终回复。

只交付 Android。 需要同步交付匹配的桌面代码，否则 APK 不算可用。保留原有宠物、好友、群组和桌面聊天。手机不运行 DSH、模型或工具；不连接裸模型端口，不启动第二个 Runner、DSH Web 或第三方 Remote，不通过 Supabase 中转 AI 消息。桌面当前模型选择生效，首期用本地 Qwen4 验收。

不做原生鸿蒙、iOS、全历史管理、跨会话控制、文件传输、远程终端、修改模型、远程批准敏感工具、离线推送、商店上架或自研 MCP。桌面需要人批准时手机提示「请在电脑确认」，不得绕过审批。

## 2. 先交接正确的源码

调研时 Git HEAD 为 `26bb8bd`，工作区另有未提交修改和未跟踪依赖模块，不能假定单独检出该提交就能运行。 交接人提供经过脱敏的完整工作快照或包含必要变更的分支；接手人记录实际基线、未提交差异与已知失败，不覆盖并行修改。

先读 桌面环境说明、启动器、桌面主进程、Runner、Flutter 入口、移动端依赖。

`runtime/qwen4-agent-harness` 的私有 `dsh-home`、工作区、虚拟环境、模型权重及凭据不随 Git 分发。没有完整宿主环境时使用 Runner 测试夹具 和模拟事件先开发；真实联调留给具备运行环境的机器，不能用模拟数据冒充通过。

开工前记录 `git status --short`、`git rev-parse HEAD`，分别跑原版桌面测试和 Flutter 构建。原版失败应先记录原因和复现方法。不要把原有工作树、日志、会话、账号或配置整体打包给他人。

## 3. 设计及代码落点

```mermaid
flowchart LR
  phone["猫猫糕 Android · 电脑页"] <-->|"HTTPS 命令与 SSE 事件"| serve["Tailscale Serve · 仅私网"]
  serve <-->|"127.0.0.1"| bridge["移动端接口与会话授权"]
  bridge <--> actions["共用聊天操作"]
  chat["桌面聊天窗口"] <-->|IPC| actions
  actions <--> runner["现有 DshRunner"]
  runner --> runtime["现有模型、工具和会话存储"]
```

### Windows 桌面

- `dsh-desktop.cjs`：在现有 Runner 初始化后接入移动桥。抽取 `dsh:send` 里已有的卸载等待、退出检查、模型就绪与并发约束，桌面与手机共用。手机只提交文本，不能读取或消费桌面 `pendingAttachments`、引用、输入草稿。异步等待后、调用 Runner 前重新检查授权、当前会话和任务。
- 新增 `mobile-bridge.cjs`：负责回环 HTTP、配对授权、白名单数据投影、命令去重和 SSE。优先复用 `runner.snapshot()`、`getRunForArchiveKey()`、`send()`、`cancel(archiveKey)`、`answerPendingQuestion()` 与 `state`、`live-answer` 事件，不改变 Runner 的执行语义。不要代理通用 Electron IPC 或复用内部 追问桥 的密钥和路由。
- `dsh-chat-preload.cjs`、`dsh-chat.html`、`dsh-chat.js`、`dsh-chat.css`：将模型连接状态卡、`会话记忆（读写/只读/禁用/管理）`、模型与推理长度选择、以及「连接手机…」按钮统一收口到右上角「设置」面板中，避免遮挡左侧历史对话目录；弹窗显示共享会话、配对二维码、设备确认、授权范围切换（默认 `all`：全部会话/可切换与新建，保留 `single` 单会话严格隔离模式）、连接状态、暂停原因和撤销按钮。仅本地授权窗口能管理共享。最小化到托盘继续服务；停止共享、退出和初始化失败时清理监听、订阅及本功能创建的代理。
- `main.js`、`renderer/index.html`、`renderer/login.html`、`renderer/social.html`、`renderer/tutorial.html`、`renderer/supabase-client.js`、`renderer/vendor/supabase.js`：恢复桌面猫猫糕右键社交入口（「登录 / 服务器」、「联机（好友 / 群组）」、「联机教程」），本地内置 `@supabase/supabase-js` UMD 包（零外部 CDN 依赖），采用仅对用户配置 `supabaseUrl` 放行的域名白名单机制，并保留 `chatWindow` 与 `toolsWindow` 100% 禁外网策略；完整零代码开服指南见 [SOCIAL-GUIDE.md](SOCIAL-GUIDE.md)。

### Android

- `main_scaffold.dart`：Android 增加「电脑」入口，不依赖好友登录，不破坏其他平台构建。沿用猫猫糕主题、头像和深浅色；不直接复用 私信页 的 Supabase 与本地归档逻辑。
- 在 `catcake/mobile/lib/remote/` 新增协议模型、网络连接、配对页与聊天页。网络层负责 SSE、重连、凭证和去重；界面只消费状态、发出用户操作。优先用 [Flyer Chat](https://pub.dev/packages/flutter_chat_ui) 与 `flutter_chat_core` 的内存控制器；先用假数据验证长文本、中文键盘、流式替换和聊天滚动。不合适允许用现有 Flutter 列表组件替代，不复制整套 Electron 网页。
- 扫码优先 [mobile_scanner](https://pub.dev/packages/mobile_scanner)，凭证用 Android Keystore 支持的安全存储。相机只在扫码时申请，拒绝后给重试指引。检查 `AndroidManifest.xml` 与 网络安全配置，不全局放开明文流量。依赖通过包管理器解析，提交变更后的 `pubspec.lock`、`package-lock.json`，不在运行时下载代码。
- 页面至少覆盖：未配对、等待电脑确认、正在连接、已同步、执行中、等待回答、网络中断、共享暂停、已撤销。显示用户/助手消息、工具名与状态、可取消的运行任务。已滚动查看历史时不强制跳到底部。关闭手机页面只断开订阅，不发送停止指令。

## 4. v1 接口约定（待实现）

协议基址为桌面配对提供的 `https://<设备域名>:<端口>/v1`。JSON UTF-8；SSE 使用 `text/event-stream`。除一次性配对外所有请求包含 `Authorization: Bearer <设备凭证>`，凭证不放 URL。服务端决定共享范围，客户端提交 ID 只用于核对，不用于任意查档。

- `POST /v1/pair`：二维码仅含协议版本、HTTPS 地址、短时随机配对码。手机提交配对码和设备显示名，两端显示一致的确认信息。桌面确认方可签发设备凭证和绑定的 `archiveKey`；拒绝、过期、重复兑换均失败。建议有效期 2 分钟，单次使用，配对请求限频；一次只允许一台授权手机。等待确认可用有界长请求，取消或超时后清理。
- `GET /v1/state`：仅返回 `archiveKey`、`revision`、最近消息、`phase`、当前 `runId`、`liveAnswer`、`pendingQuestion`。最近消息使用稳定 `id` 和 `role`；用户/助手只给可见正文与时间，工具只给名称和状态。按最近 50 条及响应字节上限裁剪，标明截断。不得直接发送 `chatState()` 或整个 `snapshot()`；不传思考内容、工具入参和原始结果、内部路径字段、堆栈、环境变量、认证信息或其他会话列表。
- `GET /v1/events`：建立 SSE 时先下发一致快照，随后推送 `message`、`live`、`phase`、`question`、`paused` 等带修订号的事件。首包与订阅之间不漏事件。心跳保活，断网退避重连，回前台重新取快照。旧版本忽略、缺号重同步。`live-answer.text` 是可清空、可替换的完整暂存文本，不是追加片段；最终消息按 ID 合并并清除临时气泡。没有流式事件时只显示真实进度，禁止伪造逐字输出。
- `POST /v1/messages`：`{archiveKey, operationId, prompt}`，仅接收去首尾空白后 1–32000 字符的文本。通过桌面共用逻辑进入原 Runner。返回接受回执，不把接受当完成。禁止客户端传 shell、任意本地路径、模型参数、附件 ID 或通用工具 RPC。
- `POST /v1/answers`：`{archiveKey, runId, requestId, operationId, answers, skipped}`，`answers` 中每项为 `{id, selected, custom?}`，复用现有单选、多选、自定义回答及显式跳过语义。验证当前问题、选项与请求 ID；已在电脑回答则拒绝旧提交并刷新。
- `POST /v1/cancel`：`{archiveKey, runId, operationId}`。仅匹配当前未结束的任务才执行 `runner.cancel(archiveKey)`，不能回退到默认活动任务或 `cancelAll()`。提示已完成的文件或网络操作不会回滚。
- **可选完全访问扩展与富交互实时同步（`accessScope: "all" | "single"`，默认 `"all"`）**：在桌面「设置 → 连接手机…」中可自由切换「全部会话（可切换与新建）」或「仅当前会话（单会话隐私隔离）」（支持实时切换）。
  - **严格 `single` 模式隔离（A02–A09）**：完全不返回 `conversations`、`backgroundRuns`、`modelConfig`、`thinking`、引用/工作区媒体路径，桌面切至其他会话立即触发 `paused`；调用会话目录、删除、模型设置或 `/v1/media` 一律返回 `403 SCOPE_FORBIDDEN`。
  - **开启 `all` 模式时**：
    - `GET /v1/state`、SSE `snapshot` 与 `POST /v1/pair` 返回 `accessScope: "all"`、`title`、`memoryMode`、`modelConfig`、`telemetry`、`backgroundRuns` 及脱敏 `conversations` 目录（仅含 `id`/`title`/`messageCount`/`updatedAt`/`active`/`running`/`waitingQuestion`），富消息在白名单边界内携带 `thinking`/`thinkingMs`、`quotes`、`references`、`attachments` 与 workspace `media`。
    - `GET /v1/events` 在任务运行期间以 `0.5s`（`500ms`）心跳节拍推送 `telemetry` 事件（实时 `tps`、`avgTps`、`prefillTps`、`engineState`、`contextTokens`、`contextWindow`、`liveThinking`），移动端不阻塞历史滚动并对齐渲染 `RemoteMarkdownView`（标题、代码块语法高亮与复制、GFM 表格、`[!NOTE]`/`[!TIP]`/`[!WARNING]`/`[!CAUTION]` 提示框、任务列表、KaTeX 公式样式文本）、`RemoteThinkingCard` 实时计时折叠卡片、聚合工具执行时间线及认证后的工作区图片/视频预览（`GET /v1/media` + `POST /v1/media/open-desktop`，严格防路径穿越）。
    - 新增会话管理与模型设置端点：`GET /v1/conversations`、`POST /v1/conversations/new`、`POST /v1/conversations/select`、`GET /v1/conversations/delete-info`、`POST /v1/conversations/delete`（含隔离工作区文件夹同步删除选项）、`POST /v1/memory-mode`（`write`/`read`/`off` 与桌面双向同步）、`POST /v1/model-config`（切换模型、思考强度、上下文长度）；手机端模型与更新控制统一收口在右上角「⚙ 设置」底部面板中。
    - `all` 模式下 `/v1/messages`（含手机引用消息 `quotes` 与引用历史对话 `references`）、`/v1/answers`、`/v1/cancel` 仍按请求携带的 `archiveKey` 严格核对存在性与并发状态，手机端依然不消费桌面 `pendingAttachments`，敏感工具审批仍保留在电脑端。
- **Tailscale 私网一键更新（`GET /v1/app-update` & `GET /v1/app-update/apk`）**：
  - 需携带有效 `Authorization: Bearer <设备凭证>`（即使 `single` 模式下共享处于 `paused` 也允许已授权设备获取自身升级包，不暴露桌面本地路径 `filePath`）。
  - 桌面端自动探测 `catcake/mobile/build/app/outputs/flutter-apk/` 下最新的 `app-release.apk`（优先）或 `app-debug.apk`，按 `{filePath, sizeBytes, mtimeMs}` 缓存计算 `SHA-256`、`versionName`、`versionCode`，并在「连接手机」弹窗「安装包分发」行显示就绪状态；停止共享或撤销设备时立即销毁进行中的下载流。
  - 手机端通过本地 `catpet/updater` 通道计算当前已安装 `base.apk` 的 SHA-256（支持同 `versionCode` 开发构建按 SHA-256 差异检测更新），流式下载 `.part` 文件并逐块校验 `SHA-256` 一致后才提交安装；默认走 `PackageInstaller.Session`（`FLAG_MUTABLE` 显式组件 `PendingIntent` 兼容 `targetSdk 36`）并在异常/受限容器自动降级至 `FileProvider` + `ACTION_VIEW`；依赖 `UpdateInstallReceiver`（监听 `STATUS_SUCCESS` 与 `ACTION_MY_PACKAGE_REPLACED`）在覆盖更新完成后自动重启应用。

写操作使用独立 `operationId`。在执行前按设备、会话、操作 ID 原子登记，重复同内容返回已有回执，不同内容冲突；缓存设置上限及过期时间。网络超时后先同步，不盲目重发；进程重启后不承诺跨重启去重。错误返回稳定码和脱敏提示：400 输入不合法、401/403 未授权或撤销、409 会话切换/过期/忙、413 超限、429 限流、503 宿主不可用。限制请求大小、连接数量及慢客户端缓冲。

## 5. 私网与安全要求

默认关闭。用户主动开启后仅监听 `127.0.0.1`，用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 提供私网 HTTPS。开启前检查 `tailscale serve status --json` 与 `tailscale serve status`，不覆盖已有配置。推荐独立端口和受管前台进程；手动联调示例 `tailscale serve --https=8443 http://127.0.0.1:<bridgePort>`，替换实际回环端口且确认 8443 空闲。注意：**Tailscale `1.106.3` 的前台 Serve 映射会出现在 `tailscale serve status --json` 的 `Foreground` 字段中，但纯文本 `tailscale serve status` 对前台进程仍显示 `No serve config`**，就绪检测与清理检查必须以 `--json` 为准。停止只关闭本功能拥有的映射，禁止 `serve reset` 或 Funnel。

私网可达不等于已授权。 手机校验 HTTPS 主机及证书，不忽略证书错误、不把凭证转发给重定向主机。电脑令牌用安全随机数生成，只保存验证所需摘要；设备凭证可撤销。二维码、密钥、个人域名、真实聊天不得出现在日志、截图证据或仓库里。AI 消息只在手机内存保留。

仅共享会话 A。切到 B 时立即停止 A 的数据流和写操作，手机显示暂停，不能读取 B，不能借手机自动切回 A。回到 A 后由桌面明确恢复共享。删除 A、撤销设备或停止共享立即使旧连接失效并清空手机可见敏感状态。桌面重启默认不自动联网共享。注意 `snapshot().busy` 可能代表后台会话，当前任务状态必须按 `archiveKey`、`viewBusy` 和匹配的 `run` 判断。

手机指令能间接触发电脑工具，配对提示必须说明这一点。保持桌面已有安全策略及授权流程。任何情况下不得代理模型端口 18180、内部追问端口、ADB、调试器、MCP 或 Electron 调试端口。

## 6. Windows 开发环境与构建

以下均为接手开发者执行的命令，PowerShell 从仓库根目录开始，每步成功后继续。首次安装 SDK、启用 Windows 功能、绑定私网或登录账号，需取得机器所有者同意。

Node.js `v24.17.0`、npm `11.13.0`（桌面端新增 `qrcode@1.5.4`）；Flutter `3.50.3`（stable）/ Dart `3.14.3` / DevTools `2.61.0`；OpenJDK Temurin `17.0.21.1+2`；Android SDK Platform `android-36`（含插件所需的 `android-34`/`android-35`）、Platform Tools `37.0.3`（`adb 1.0.41`）、Build Tools `36.0.0`、NDK `28.2.13676358`、CMake `3.22.1`。**构建兼容性实测修正**：Flutter `3.50.3` 的 `DependencyVersionChecker.kt` 强制拒绝 Gradle 9.1.0 / AGP 9.0.1 / Kotlin 2.3.20，因此 `catcake/mobile/android/` 已升级为 **Gradle `9.5.0`、AGP `9.3.1`、Kotlin `2.4.20`**，并在 `gradle.properties` 中设置 **`kotlin.incremental=false`** 以规避 Windows 下 Kotlin `2.4.20` 的 `KotlinCompileDaemon` 缓存关闭失败（`Could not close incremental caches: *.tab`）；同时在 `android/build.gradle.kts` 中禁用了 `lintVital`（因 AGP `9.3.1` 的 `lintVitalAnalyzeRelease` 在 JDK 17 下调用 JDK 21 API `List.removeLast()` 会报错）。另在 [MainActivity.kt](catcake/mobile/android/app/src/main/kotlin/com/catpet/cat_pet_mobile/MainActivity.kt) 通过 `getFlutterShellArgs()` 显式注入 `--impeller-backend=opengles`，避免部分 ARM/容器环境（如 HarmonyOS 卓易通）因 Vulkan 虚拟驱动不完整黑屏闪退。

本机开发工具经机器所有者同意后安装于 `D:\dev`（`JAVA_HOME=D:\dev\jdk-17`、`ANDROID_HOME=D:\dev\android-sdk`、Flutter 位于 `D:\dev\flutter`，均通过用户级环境变量配置，未改动 Windows 系统可选功能/WHPX）。由于未启用 WHPX，本地运行态与双 MCP 验收使用已运行的 **MuMu Player 12（Android 12，`127.0.0.1:16384`）**，真机蜂窝外网验收（A07）仍需物理手机完成。Android 的 `local.properties`、Gradle 启动脚本和 wrapper JAR 被 `.gitignore` 排除，由 Flutter 构建自动生成；保留定制 `network_security_config.xml`，未直接用模板覆盖工程。

**Windows 代理环境实测注意事项**：若开发机启用本地 HTTP 代理（如 `127.0.0.1:7890`）：
1. 运行 `flutter test`、`dart mcp-server` 或连接 DTD/VM Service 前必须设置 `$env:NO_PROXY = "127.0.0.1,localhost"`，否则回环请求会被代理拦截导致超时或失败。
2. 通过 `$env:GRADLE_OPTS` 传递代理参数时，**严禁**在其中包含未转义的竖线 `|`（例如不要写 `-Dhttp.nonProxyHosts=127.0.0.1|localhost`），因为 `gradlew.bat` 在 `cmd.exe` 中会把 `|` 解析为管道导致构建报错；仅传 `-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=7890 -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=7890` 即可。
3. 运行 `flutter analyze` 检查新增与改动 Dart 文件时，Flutter `3.50.3` 会将 `package:flutter/material.dart` 提示为 `deprecated_member_use` 信息级（`info`）提示（建议迁移至 Flutter 3.47+ 的 `package:material_ui/material_ui.dart`），为保持与现有工程一致暂保留 `package:flutter/material.dart`，验证使用 `flutter analyze --no-fatal-infos`。

```powershell
node --version
npm --version
java -version
flutter --version
flutter doctor -v
adb version
adb connect 127.0.0.1:16384 # 使用 MuMu Player 12 时连接内置 ADB 端口
adb devices -l
tailscale version
tailscale serve status --json
```

### 桌面端

```powershell
Push-Location .\catcake\desktop
npm ci
npm test
Pop-Location
.\Start-CatCake-DSH.cmd
```

`npm ci` 仅在干净交接副本中使用。启动前确认本地运行时已恢复，完全退出旧版猫猫糕，防止单实例机制复用旧进程。先从桌面发一条无副作用的测试消息，确认 Runner 可用，再开启手机共享。开发机没有本地模型时仅运行夹具测试并报告联调阻塞。

### Android 端

```powershell
Push-Location .\catcake\mobile
flutter pub get
flutter analyze --no-fatal-infos lib/main.dart lib/api.dart lib/pages/main_scaffold.dart lib/pages/login_page.dart lib/pages/server_page.dart lib/pages/tutorial_page.dart lib/remote test/remote
flutter test --timeout=20s
flutter clean
flutter pub get
flutter build apk --release
flutter build apk --debug
adb devices -l
$serial = 'emulator-5554' # 替换成 adb 返回的实际 ID
adb -s <device-id> install -r .\build\app\outputs\flutter-apk\app-release.apk
Get-FileHash .\build\app\outputs\flutter-apk\app-release.apk -Algorithm SHA256
Get-FileHash .\build\app\outputs\flutter-apk\app-debug.apk -Algorithm SHA256
Pop-Location
```

日常调试在 `catcake/mobile/` 执行 `flutter run -d <设备ID>` 或用 Dart MCP `launch_app` 二选一，不要启动两个调试会话。**重要坑位提醒**：针对 `x86_64` 模拟器执行 `flutter run` 会触发 `-Ptarget-platform=android-x64` 单架构重编并**覆盖** `build/app/outputs/flutter-apk/app-debug.apk`，导致打包产物丢失 `lib/arm64-v8a/libflutter.so`，真机与卓易通打开即黑屏秒退；因此最终交付 APK 前必须执行 `flutter build apk --release`（与/或 `flutter build apk --debug`），此后不得再运行 `flutter run`，并用压缩包校验 `lib/arm64-v8a/libflutter.so` 存在后再分发。当前包名 `com.catpet.cat_pet_mobile`。安装前检查同包名签名，冲突时使用独立测试设备或获批的测试包名，不卸载用户应用、不清空数据。模拟器可使用测试夹具或让模拟器本身加入私网；不得假设自动继承 Windows 的 Tailscale。扫码、移动网络与后台恢复以真机为准。

交付物为内部测试 APK。`build.gradle.kts` 当前 `release` 仍使用 `debug` 签名（因此 `app-release.apk` 仅作 AOT 内部测试包使用，推荐用于在 ARM64 真机与 HarmonyOS 卓易通容器中规避 JIT 兼容限制），不能当成生产包交付；不要提交 keystore 或口令。

## 7. MCP 开发调试要求

仅开发机使用，不随 APK 分发。经开发机所有者批准后，已将以下两项合并到 `%USERPROFILE%\.cursor\mcp.json`（保留原有 `ask-search` 与 `academic-search`，未覆盖已有项）。Windows 下使用 `npx.cmd` 与明确 Dart SDK 绝对路径：

```json
{
  "mcpServers": {
    "android-mobile": {"command": "npx.cmd", "args": ["-y", "@mobilenext/mobile-mcp@1.0.22"]},
    "dart": {"command": "D:\\dev\\flutter\\bin\\cache\\dart-sdk\\bin\\dart.exe", "args": ["mcp-server"]}
  }
}
```

- [Mobile Next](https://github.com/mobile-next/mobile-mcp)（实测 `@mobilenext/mobile-mcp@1.0.22`，清单共 37 个工具）：已核对 `tools/list`，在 `127.0.0.1:16384` 上实测 `mobile_list_available_devices`、`mobile_install_app`、`mobile_launch_app`、`mobile_list_elements_on_screen`、`mobile_click_on_screen_at_coordinates`、`mobile_fill_text`、`mobile_type_keys`、`mobile_save_screenshot`、`mobile_get_device_logs`、`mobile_terminate_app`。**实测限制与替代方式**：`mobile_type_keys` 仅能输入 ASCII（`abc123` 成功），中文字符（`你好`）虽返回 `isError=false` 但会被 ADB 键值注入静默丢弃；**替代方案**为调用无障碍设值工具 `mobile_fill_text`（实测成功写入 `猫猫糕中文测试`）、真机系统输入法或 Dart MCP `flutter_driver_command`（`enter_text`）。另 `mobile_save_screenshot` 的保存路径仅允许 `%TEMP%` 或当前工作区路径。
- [官方 Dart MCP](https://github.com/dart-lang/ai/tree/main/pkgs/dart_mcp_server)（Dart SDK `3.14.3` 内置 `dart mcp-server`，清单共 14 个工具）：通过单一会话 `flutter run -d 127.0.0.1:16384 --print-dtd` 获取 DTD 地址后，实测调用 `dtd`（`listDtdUris` / `connect` / `listConnectedApps`）、`widget_inspector`（`get_widget_tree`）、`get_runtime_errors` 和 `hot_reload`（165ms 热重载成功）。注意若工作机启用了本地代理，启动 `dart mcp-server` 时需配置 `NO_PROXY=127.0.0.1,localhost`，否则 `pub.dev` 或本地 WebSocket 连接可能异常。

验收证据需明确标注 MCP、CLI、IDE、人工，不得把 ADB 命令行截图标作 MCP 成功。缺失的可选工具不要求自己开发；两套核心 MCP 未能实际接通须列为阻塞或待确认例外。

## 8. 测试与独立验收标准

新增 `test/mobile-bridge.test.cjs` 与 `catcake/mobile/test/remote/` 下的行为测试。现有 `widget_test.dart` 只有占位断言，不能当作本功能覆盖。桌面测试用隔离目录和伪 Runner/真实 Runner 夹具，手机用可控事件流，不依赖私人账号。以下编号用于交付报告。

- **A01 基线与构建**：交接副本按文档构建 APK，附版本、哈希和测试结果。桌宠、桌面旧会话、附件、好友群组入口不回退；无社交登录也可进入「电脑」。
- **A02 配对与撤销**：共享默认关闭；未授权、过期码、重放码、拒绝配对及撤销后的旧凭证均无法读写。撤销会终止已有 SSE。仅本功能代理被清理。
- **A03 同一会话**：桌面 A 输入随机测试短语，手机看到并续聊，电脑只新增一次用户请求和一次最终回复。电脑当前选择的模型和工作区不被手机更改。
- **A04 流式一致性**：用 `甲 → 甲乙 → 空 → 丙 → 最终丙` 的事件序列证明替换、撤回、去重正确。工具状态不泄露原始输出；断线期间完成的最终回复能恢复。
- **A05 追问与取消**：单选、多选、自定义、显式跳过正确。电脑先回答后手机旧提交被拒绝；停止 A 不影响后台 B，过期 `runId` 不能取消新任务。
- **A06 并发与隔离**：模拟卸载等待期间切换会话、双击发送、重复 `operationId`、网络丢回执，证明不会把消息发到 B 或重复执行。切到 B 后手机收不到 B 的标题、消息或进度。
- **A07 真机外网**：安卓关闭 Wi-Fi、开启移动数据和 Tailscale，完成续聊。锁屏或断开手机网络，确认电脑仍执行；回前台后恢复一致状态。模拟器演示不代替本项。没有真机或私网权限时标「阻塞」，不能标通过。
- **A08 MCP**：提交两个 MCP 的实际工具清单节选、一次设备侧操作链及一次运行态检查/热重载证据。记录无法支持的操作、替代方式和原因。
- **A09 隐私与回归**：用合成敏感字段检查设备响应和日志，确认无密钥、无完整内部快照、无未共享会话信息，不向社交服务写入 AI 消息。托盘、停止共享、退出、重启行为均符合第 5 节。

## 9. 提交给验收人的材料

- 可复现的源码分支或完整补丁、基线与交付提交标识、必要锁文件、变更清单及回退方法。不要混入他人未完成修改。
- `app-debug.apk`、SHA-256、实际包名、版本号、签名类型、匹配的桌面版本及启动说明。无需另做 Windows 安装程序。
- `BUILD-ANDROID.md` 实测修订版和 `ACCEPTANCE-ANDROID.md`：逐项记录 A01–A09 的设备、步骤、预期、实测、通过/失败/阻塞及证据路径。附脱敏测试输出、MCP 调用记录和真机短视频或截图；不提供活跃二维码、凭证、真实对话或个人配置。
- 记录已知限制、未执行项和是否变更 Windows 功能、Tailscale 映射或开发机配置。移交前停止临时共享，撤销测试设备；不清空用户已有映射或数据。

验收规则：开发者自测不等于最终验收。验收人核对 APK 哈希与桌面源码，独立复跑构建和隔离测试，抽查 MCP，复核真机续聊、撤销及跨会话隔离。必要证据缺失标「待验」；越权、串会话、误停或重复执行、泄密、无法构建均阻止通过。不得用展示样机、纯模拟后端或独立 DSH 客户端替代真实交付。
