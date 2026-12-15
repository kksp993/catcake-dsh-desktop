import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

/// 联机教程：区分「加入朋友的服务器」和「自己建服务器」两种身份
class TutorialPage extends StatefulWidget {
  const TutorialPage({super.key});

  @override
  State<TutorialPage> createState() => _TutorialPageState();
}

class _TutorialPageState extends State<TutorialPage> {
  String _schema = '加载中…';
  bool _copied = false;
  bool _buildTab = false; // false=加入服务器 true=自己建

  @override
  void initState() {
    super.initState();
    rootBundle.loadString('assets/schema.sql').then((t) {
      if (mounted) setState(() => _schema = t);
    }).catchError((_) {
      if (mounted) setState(() => _schema = '（脚本加载失败）');
    });
  }

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: _schema));
    setState(() => _copied = true);
    Future.delayed(const Duration(seconds: 2), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('联机教程')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          // 身份切换
          SegmentedButton<bool>(
            segments: const [
              ButtonSegment(value: false, label: Text('😸 加入朋友的服务器')),
              ButtonSegment(value: true, label: Text('🛠 自己建服务器')),
            ],
            selected: {_buildTab},
            onSelectionChanged: (s) => setState(() => _buildTab = s.first),
          ),
          const SizedBox(height: 20),
          if (!_buildTab) ...[
            _step(1, '向建好服务器的朋友要「联机邀请口令」',
                '对方填好服务器后，点一下「复制口令发给朋友」把那段文字发给你（无需自己注册 Supabase 或配置任何环境）。'),
            _step(2, '一键填进猫猫糕（免重启立即生效）',
                kIsWeb ? '回到登录页 →「使用自己的服务器」→ 点「一键粘贴邀请口令」，保存即可。' : '回到登录页 →「使用自己的服务器」→ 点「一键粘贴邀请口令」，保存后直接生效。'),
            _step(3, '注册个人账号并互加好友',
                '返回登录页，输入你的邮箱和密码（至少 6 位）点「注册」，再把「好友」页顶部显示的用户名告诉朋友，相互加好友即可跨电脑/手机互戳、发消息、拉群！'),
            Card(
              color: theme.colorScheme.tertiaryContainer,
              child: const Padding(
                padding: EdgeInsets.all(10),
                child: Text('💡 同一邮箱账号可同时登录桌面猫猫糕和手机猫猫糕；社交服务与电脑配对分开配置。使用远程模型或联网工具时，内容可能发送给第三方。',
                    style: TextStyle(fontSize: 12)),
              ),
            ),
          ] else ...[
            _step(1, '注册并创建项目',
                '打开 supabase.com 注册 → New Project，区域建议选 Singapore 或 Tokyo，免费套餐即可。',
                link: 'https://supabase.com'),
            _step(2, '执行建表脚本（仅这一次）',
                '项目里点左侧 SQL Editor → New query，把下方脚本全部粘贴进去 → Run。'),
            FilledButton.icon(
              onPressed: _copy,
              icon: const Icon(Icons.copy, size: 16),
              label: Text(_copied ? '已复制 ✓ 去 SQL Editor 粘贴执行' : '📋 复制建表脚本'),
            ),
            const SizedBox(height: 8),
            Container(
              height: 200,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFF2B2B3A),
                borderRadius: BorderRadius.circular(10),
              ),
              child: SingleChildScrollView(
                child: SelectableText(
                  _schema,
                  style: const TextStyle(
                    fontFamily: 'monospace',
                    fontSize: 10,
                    color: Color(0xFFD8E0EA),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 16),
            _step(3, '获取项目地址与客户端公钥',
                '打开项目主页，项目名下方的 Copy 按钮（或顶部 Connect 按钮）点开，里面就有 Project URL 和 Publishable key（sb_publishable_ 开头）。'),
            _step(4, '检查邮箱验证',
                '在 Authentication → Sign In / Providers 保持 Confirm email 开启，注册后按邮件提示确认。'),
            _step(5, '登录并分享邀请口令',
                '回到登录页填入 URL 和 key 注册；再把这两个值发给朋友，让他们走「加入服务器」流程。'),
            Card(
              color: theme.colorScheme.tertiaryContainer,
              child: const Padding(
                padding: EdgeInsets.all(10),
                child: Text('💡 只分享项目 URL 和 Publishable key，切勿发送管理员密钥或密码。请先检查数据库权限和行级安全策略（RLS）。',
                    style: TextStyle(fontSize: 12)),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _step(int n, String title, String body, {String? link}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CircleAvatar(radius: 12, child: Text('$n', style: const TextStyle(fontSize: 12))),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(body, style: const TextStyle(fontSize: 13)),
                if (link != null)
                  InkWell(
                    onTap: () => launchUrl(Uri.parse(link)),
                    child: Text(link,
                        style: const TextStyle(
                            fontSize: 13,
                            color: Color(0xFFFF5C8A),
                            decoration: TextDecoration.underline)),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
