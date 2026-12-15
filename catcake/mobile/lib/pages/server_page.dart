import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api.dart';
import '../config.dart' as builtin;

/// 自定义服务器：用户填自己的 Supabase URL 和 Publishable key，或一键粘贴/复制联机邀请口令
class ServerPage extends StatefulWidget {
  const ServerPage({super.key});

  @override
  State<ServerPage> createState() => _ServerPageState();
}

class _ServerPageState extends State<ServerPage> {
  final _url = TextEditingController();
  final _key = TextEditingController();
  String _status = '';
  bool _usingCustom = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _url.dispose();
    _key.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final p = await SharedPreferences.getInstance();
    if (!mounted) return;
    setState(() {
      _url.text = p.getString('sbUrl') ?? builtin.supabaseUrl;
      _key.text = p.getString('sbKey') ?? builtin.supabaseAnonKey;
      _usingCustom = (p.getString('sbUrl') ?? '').isNotEmpty;
    });
  }

  Future<void> _save() async {
    final cleanUrl = _url.text.trim();
    final cleanKey = _key.text.trim();
    if (cleanUrl.isEmpty || cleanKey.isEmpty) {
      setState(() => _status = '⚠️ 请填写完整的 Supabase URL 和 Key');
      return;
    }
    final p = await SharedPreferences.getInstance();
    await p.setString('sbUrl', cleanUrl);
    await p.setString('sbKey', cleanKey);
    await Api.configureServer(url: cleanUrl, key: cleanKey);
    if (!mounted) return;
    setState(() {
      _usingCustom = true;
      _status = '✅ 已保存并立即生效，返回即可注册/登录！';
    });
  }

  Future<void> _pasteInvite() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final raw = (data?.text ?? '').trim();
    if (raw.isEmpty) {
      setState(() => _status = '⚠️ 剪贴板为空，请先复制朋友发来的联机邀请口令');
      return;
    }
    String? url;
    String? key;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        url = (decoded['url'] as String?)?.trim();
        key = (decoded['key'] as String?)?.trim();
      }
    } catch (_) {}
    url ??= RegExp(r'https://[a-zA-Z0-9.-]+\.supabase\.co').firstMatch(raw)?.group(0);
    key ??= RegExp(r'\b(?:sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b')
        .firstMatch(raw)
        ?.group(0);
    if (url == null || url.isEmpty || key == null || key.isEmpty) {
      setState(() => _status = '⚠️ 未识别到有效的 Supabase URL 和 Key');
      return;
    }
    _url.text = url;
    _key.text = key;
    await _save();
  }

  Future<void> _copyInvite() async {
    final cleanUrl = _url.text.trim();
    final cleanKey = _key.text.trim();
    if (cleanUrl.isEmpty || cleanKey.isEmpty) {
      setState(() => _status = '⚠️ 请先填入服务器 URL 和 Key');
      return;
    }
    final invite = jsonEncode({
      'app': 'catcake-social-v1',
      'url': cleanUrl,
      'key': cleanKey,
    });
    await Clipboard.setData(ClipboardData(text: invite));
    if (!mounted) return;
    setState(() => _status = '✅ 已复制联机邀请口令！发给朋友点「一键粘贴」即可加入');
  }

  Future<void> _reset() async {
    final p = await SharedPreferences.getInstance();
    await p.remove('sbUrl');
    await p.remove('sbKey');
    await Api.configureServer(url: builtin.supabaseUrl, key: builtin.supabaseAnonKey);
    if (!mounted) return;
    setState(() {
      _url.text = builtin.supabaseUrl;
      _key.text = builtin.supabaseAnonKey;
      _usingCustom = false;
      _status = '✅ 已清除自定义服务器配置';
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('自己的服务器')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          if (_usingCustom)
            const Card(
              color: Color(0xFFE8F5E9),
              child: Padding(
                padding: EdgeInsets.all(10),
                child: Text('当前使用：自定义服务器（免重启实时生效）', style: TextStyle(fontSize: 13)),
              ),
            ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _pasteInvite,
                  icon: const Icon(Icons.content_paste_go, size: 17),
                  label: const Text('一键粘贴邀请口令'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _copyInvite,
                  icon: const Icon(Icons.share, size: 17),
                  label: const Text('复制口令发给朋友'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          const Text('Supabase Project URL', style: TextStyle(fontSize: 12, color: Colors.grey)),
          const SizedBox(height: 4),
          TextField(
            controller: _url,
            decoration: const InputDecoration(
              hintText: 'https://你的项目.supabase.co',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 14),
          const Text('Publishable key / anon key', style: TextStyle(fontSize: 12, color: Colors.grey)),
          const SizedBox(height: 4),
          TextField(
            controller: _key,
            decoration: const InputDecoration(
              hintText: 'sb_publishable_... 或 eyJhbGciOi...',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 20),
          FilledButton(onPressed: _save, child: const Text('保存并立即连接')),
          const SizedBox(height: 8),
          OutlinedButton(onPressed: _reset, child: const Text('恢复默认 / 清空配置')),
          const SizedBox(height: 12),
          Text(
            _status,
            style: TextStyle(
              color: _status.startsWith('⚠️') ? Colors.orange.shade800 : Colors.green,
              fontSize: 13,
            ),
          ),
          const SizedBox(height: 16),
          const Text(
            '还没有自己的服务器？返回上一页点「联机教程」，5 分钟纯网页点击就能免费搭好，无需写任何代码。',
            style: TextStyle(fontSize: 12, color: Colors.grey),
          ),
        ],
      ),
    );
  }
}
