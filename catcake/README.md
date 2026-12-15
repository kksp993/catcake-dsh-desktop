# CatCake DSH · 应用源码

[项目首页](../README.md) · [Windows 源码部署](../DEPLOYMENT.md) · [桌面技术说明](README-DSH.md) · [Android 构建与配对](mobile/README.md)

这里是 **CatCake DSH v0.1.0** 的应用目录。原作 [桌宠猫猫糕](https://github.com/jinghangyan/StarRail_CatCakesDesktopPet) 的复用基线为 [v3.2.1](https://github.com/jinghangyan/StarRail_CatCakesDesktopPet/tree/23cd2f3b3d670d1b42d040e476babdd0dd75cc6a)。原作的安装包、支持平台和更新版本与本项目分开，不要用原版安装程序覆盖本项目。

- `desktop/`：沿用桌宠渲染、角色、交互和托盘。`dsh-desktop.cjs` 是集成版入口，`dsh-runner.cjs` 负责运行 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 并处理任务事件，`mobile-bridge.cjs` 处理设备授权与共享。
- `mobile/`：在原有 Flutter 客户端基础上加入远程会话与配对。仅使用桌面功能不需要构建它。
- `supabase/`：好友与群组的数据库脚本，参见[联机说明](../SOCIAL-GUIDE.md)。这不是助手会话的后端。
- `tools/`：上游工具与参考资料，不是桌面运行依赖。

## 原作署名

感谢原作者 **@渊源远愿**，保留原项目特别鸣谢：**@黎昼、@Ricer_Chung、@素素素嘻🌱、@Kimi**。

猫猫糕形象来自《崩坏：星穹铁道》。本项目是独立维护的非官方同人二次开发。代码许可不代表获得角色、动作、模型、声音或其他素材的再分发授权。
