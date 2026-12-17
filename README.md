<div align="center">
  <img src="./catcake/desktop/renderer/cakes-art/cake01.webp" width="168" alt="猫猫糕桌宠立绘">
  <h1>CatCake DSH · 猫猫糕桌面助手</h1>
  <p><strong>双击开聊，贴边等结果。离开电脑，手机接着聊。</strong></p>
  <p>v0.1.0　·　Windows x64 源码版　·　Android 可选客户端</p>
  <p>
    <a href="./DEPLOYMENT.md">从零部署</a> ·
    <a href="./DEPLOYMENT.md#provider">接入已有模型</a> ·
    <a href="./DEPLOYMENT.md#basalt">本机推理</a> ·
    <a href="./catcake/mobile/README.md">连接手机</a> ·
    <a href="./PRIVACY.md">数据与权限</a> ·
    <a href="./DEPLOYMENT.md#faq">常见问题</a>
  </p>
</div>

**CatCake DSH 是一款把 AI 任务进度带到桌面上的助手。** 双击猫猫糕，把一份表格交给它，收起聊天窗口，继续写自己的报告。任务完成时，贴边的猫猫糕会探出来提醒你。回到对话，可以查看工具做了什么，打开工作目录核对生成的文件，或接着提问。

**特别感谢 [@渊源远愿](https://space.bilibili.com/291097096) 创作并分享[《桌宠猫猫糕》](https://github.com/jinghangyan/StarRail_CatCakesDesktopPet)，让猫猫糕从《崩坏：星穹铁道》来到了我们的桌面。**

CatCake DSH 在原作基础上二次开发，使用 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 执行任务。它不是原版桌宠的官方更新，也不是游戏自动化工具。**DSH 是智能体运行框架，模型由你选择**，使用它不代表必须购买某一家模型服务。

## 本次更新 · 2026-12-17

- **科研文献助手**：在「技能 → 信息调研」中查看。试试「把这些论文整理成参考文献」：默认按 GB/T 7714 数字顺序编码，重复引用沿用原编号。说「只给我 BibTeX」即可切换格式，两种格式都省略 DOI。[查看示例](runtime/qwen4-agent-harness/work-skills/academic-research/SKILL.md)
- **撤回并修改提问**：从选中的提问起撤回本轮及后续对话，模型上下文也回到发送前。已执行的命令、文件修改和网络操作不会撤销。[数据保留说明](PRIVACY.md)
- **桌宠与聊天**：桌面和侧栏共用一只猫猫糕，新增尾巴互动和任务动作，改进分享长图排版与并行搜索进度显示。
- **实验性电脑操控**：升级至 DSH `0.3.0-rc.3`，支持 Windows 应用授权与窗口预览。可选的 Slipwing 默认关闭，脚本具有本机 Node.js 权限，需逐次确认。[安装与授权说明](DEPLOYMENT.md#install)

## ✨ 从一句话到一份能检查的结果

- **不用盯着聊天框。** 桌宠反映任务状态，聊天窗口展示工具调用和回复。关闭聊天窗口不会中断任务；需要安静时可以关掉气泡、开启免打扰或最小化到托盘。
- **每段对话都有工作现场。** 添加文档、图片、表格或代码，围绕附件追问。历史会话可恢复，也可以引用前面的内容继续整理。具体文件能力取决于模型和已安装的工具。
- **自己决定在哪儿推理。** 可接入已有模型 API，或在兼容的 Windows 电脑上管理 Basalt / Strata 本地引擎。使用托管引擎时可以调整上下文、查看加载状态并设置空闲卸载。
- **离开电脑也能回答追问。** 开启共享后，在已配对的 Android 手机上查看进度、回复问题或继续对话。任务仍在电脑上运行，手机不需要装模型。

<div align="center">
  <img src="./catcake/desktop/renderer/cakes-art/cake02.webp" width="94" alt="猫猫糕立绘示例二">
  <img src="./catcake/desktop/renderer/cakes-art/cake03.webp" width="94" alt="猫猫糕立绘示例三">
  <p><sub>桌宠立绘沿用上游项目。右键猫猫糕可选择角色、大小、声音和显示模式。</sub></p>
</div>

## 🚀 怎么开始？

这是**源码版**。仓库不含预装环境、推理引擎、模型权重、账号或正式签名安装包。无需先安装原版桌宠。以下两种方式都需要先完成[公共环境安装](DEPLOYMENT.md#install)。

1. **有 API 或已有模型服务**：安装桌面、DSH 与 Python 工作环境，然后[添加接入方](DEPLOYMENT.md#provider)。不需要下载 Qwen4，也不要求 CUDA。
2. **想让模型跑在本机**：先确认硬件和存储空间，按 [Basalt 部署步骤](DEPLOYMENT.md#basalt) 安装运行时并单独下载约 34.4 GB 的模型。已有 Strata 环境可按[文件清单](DEPLOYMENT.md#strata)接入。

安装完成后，双击仓库根目录的 [`Start-CatCake-DSH.cmd`](Start-CatCake-DSH.cmd)。它是启动器，不是安装器。选好模型再发送第一条消息。**Enter** 发送，**Shift + Enter** 换行。

**桌宠和 DSH 侧栏里的是同一只猫猫糕，不能同时出现。** 聊天窗口显示时，猫猫糕只在侧栏里，桌面和贴边标签都不显示。关闭或普通最小化聊天窗口，它会回到桌面或原来的贴边位置。两处共用同一套动作、台词和叫声设置。选择「最小化到托盘」则全部隐藏，任务继续运行。

### 第一个任务：让结果可复核

新建对话，先试一个只涉及示例数据的小任务：

> 把「纸张 12 元、笔 8 元、纸张 5 元」按品类合计，写入工作目录里的 `summary.csv`。如果文件已存在就停止，不要覆盖。完成后告诉我文件名和总额。

右键这条会话打开工作目录，检查纸张是否为 17 元、笔是否为 8 元，总额是否为 25 元。能收到文字回复只说明模型连通；找到正确的文件，才说明这次工具调用也成功了。

## 🧰 按需扩展

- [搜索、浏览器、文档和社区工具](DEPLOYMENT.md#tools) · [工作技能目录](runtime/qwen4-agent-harness/work-skills) · [命令行](runtime/qwen4-agent-harness/README.md)
- [媒体分析](runtime/qwen4-agent-harness/CATCAKES-MEDIA.md) · [本地 H3 视频与连接器说明](catcake/README-DSH.md) · [B 站登录和存储](runtime/qwen4-agent-harness/CREDENTIAL-VAULT.md)
- [QQ 授权快照](PRIVACY.md#qq) · [独立的只读 SQL MCP](qq-sql-mcp/README.md) · [好友和群组联机](SOCIAL-GUIDE.md)

> [!IMPORTANT]
> **本地推理不等于断网，也不等于只读。** 搜索、浏览器、远程模型及第三方连接器可能发送数据。工具能修改文件，停止任务不会撤销已完成的操作。普通会话、日志和部分登录信息可能以明文保存在本机。请先看[数据与权限](PRIVACY.md)，用普通账户和测试文件试用。

## 🛠 开发与反馈

从 [部署与更新](DEPLOYMENT.md#update)、[测试说明](test/README.md) 和 [桌面实现说明](catcake/README-DSH.md) 开始。反馈问题时请提供版本、系统、模型协议、最小复现步骤和经过检查的错误摘要，不要上传整个配置目录、聊天记录、二维码或原始诊断包。

## ❤️ 来源与致谢

- **桌宠猫猫糕**：复用 [jinghangyan/StarRail_CatCakesDesktopPet v3.2.1](https://github.com/jinghangyan/StarRail_CatCakesDesktopPet/tree/23cd2f3b3d670d1b42d040e476babdd0dd75cc6a) 的桌宠渲染、形象与互动、移动端及联机基础。感谢原作者 **@渊源远愿**，以及原项目特别鸣谢的 **@黎昼、@Ricer_Chung、@素素素嘻🌱、@Kimi**。
- **DeepSeek Harness**：提供智能体运行、会话和工具框架。本版通过 [依赖清单](runtime/qwen4-agent-harness/package.json) 引入 `@deepseek-ai/dsh`，不是自行训练的模型。
- **CatCake DSH v0.1.0**：把任务状态接到桌宠，把工作目录、会话、模型切换、工具授权和手机续聊接到同一套桌面流程。版本号独立于上述项目。

猫猫糕形象源自《崩坏：星穹铁道》。本项目为非官方同人二次开发，与游戏官方及上述项目均无官方隶属关系。角色、模型、立绘、声音、字体、代码和第三方组件各有权利归属。公开源码不代表获得这些素材的再分发或商业使用授权；分发前请分别核实许可。
