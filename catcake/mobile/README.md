# CatCake DSH · Android 远程客户端 v0.1.0

手机上的「电脑」页连接正在运行的 [CatCake DSH 桌面端](../../DEPLOYMENT.md)。模型、工具和工作文件仍在电脑侧，手机不需要下载权重。好友、群组属于另一套 [Supabase 联机功能](../../SOCIAL-GUIDE.md)，邀请口令不能用于电脑配对。

## 构建测试包

按 [Flutter Android 环境说明](https://docs.flutter.dev/platform-integration/android/setup) 安装 Flutter、Android SDK（Platform 36）、兼容的 JDK 和命令行工具。当前锁文件要求 Flutter ≥ 3.47.0、Dart ≥ 3.13.0 且 < 4.0.0。首次构建需要下载依赖和 Gradle 发行包。在仓库根目录进入工程：

```powershell
Set-Location .\catcake\mobile
flutter doctor -v
flutter pub get
flutter test test/remote
flutter build apk --debug
```

先处理 `flutter doctor` 报告的 Android 工具链和许可问题。项目保留 Gradle 9.5.0 的 wrapper 配置；若本机 Flutter 未自动补齐 wrapper，请按对应版本的 Gradle 官方说明生成。把 `build/app/outputs/flutter-apk/app-debug.apk` 仅安装到自己的测试设备。构建号 `34` 用于 Android 更新比较，与展示版本 `0.1.0` 分开。

## 配对和撤销

1. 两端安装并登录 [Tailscale](https://tailscale.com/download)，加入同一可信网络。电脑上检查 `tailscale status`，确认网络策略允许两台设备通信，并按 Tailscale 的提示启用 Serve 所需的 HTTPS。默认端口 8443，请勿将其映射到公网。
2. 打开桌面聊天 **设置 → 连接手机…**。先选择「仅当前会话」，再开启共享。选择「全部会话」会扩大历史、附件和操作的可见范围，并允许切换与新建会话。
3. 手机进入「电脑」页，授权相机扫码，核对两端显示的设备信息和确认码，再在电脑上批准。二维码过期就刷新；不要向他人发送二维码、截图或设备凭证。
4. 用一条不含隐私的普通消息验证两端同步。如果仅共享当前会话，电脑切换到其他会话时手机可能暂停，在电脑上确认目标后再恢复。QQ 私密消息不属于共享内容。
5. 临时不用时停止共享。已授权设备可能自动重连；设备丢失、转让或不再信任时，在桌面撤销设备，而不只是退出手机页面。

## 关于更新与签名

手机可从已授权的桌面获取本地 APK，更新时可能申请安装权限。桌面优先选择 `app-release.apk`，版本信息来自 `pubspec.yaml`，不是对 APK 内容的独立鉴定。更新前检查构建产物和源码版本是否一致，避免误用旧包。SHA-256 检查传输完整性，不替代签名和发布者验证。

**当前 `release` 构建仍使用 debug 签名，不要对外分发。** 正式发布前应在 Git 外保管自己的签名密钥，修改 [Gradle 签名配置](android/app/build.gradle.kts)，验证包名、签名、递增的构建号与升级兼容性。签名不同的包不能直接覆盖安装；不要为尝试更新而直接卸载有重要数据的旧版。
