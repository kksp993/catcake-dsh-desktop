import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'remote_models.dart';

class RemoteQrScannerPage extends StatefulWidget {
  final bool allowLoopbackHttp;

  const RemoteQrScannerPage({
    super.key,
    this.allowLoopbackHttp = false,
  });

  @override
  State<RemoteQrScannerPage> createState() => _RemoteQrScannerPageState();
}

class _RemoteQrScannerPageState extends State<RemoteQrScannerPage> {
  MobileScannerController? _scannerController;
  bool _handled = false;
  String? _errorText;
  int _retryEpoch = 0;

  @override
  void initState() {
    super.initState();
    _initScanner();
  }

  void _initScanner() {
    _scannerController?.dispose();
    _scannerController = MobileScannerController(
      detectionSpeed: DetectionSpeed.noDuplicates,
      facing: CameraFacing.back,
    );
  }

  @override
  void dispose() {
    _scannerController?.dispose();
    super.dispose();
  }

  void _handleRawValue(String raw) {
    if (_handled) return;
    try {
      final parsed = PairingQrPayload.parse(
        raw,
        allowLoopbackHttp: widget.allowLoopbackHttp,
      );
      _handled = true;
      if (mounted) Navigator.of(context).pop(parsed);
    } on FormatException catch (e) {
      if (mounted) {
        setState(() => _errorText = e.message);
      }
    } catch (_) {
      if (mounted) {
        setState(() => _errorText = '二维码内容无效，请扫描桌面「连接手机」中的二维码。');
      }
    }
  }

  Future<void> _openManualInputDialog() async {
    final ctrl = TextEditingController();
    final res = await showDialog<PairingQrPayload>(
      context: context,
      builder: (ctx) {
        String? dialogErr;
        return StatefulBuilder(
          builder: (ctx, setDialogState) => AlertDialog(
            title: const Text('粘贴配对 JSON'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: ctrl,
                  maxLines: 4,
                  decoration: const InputDecoration(
                    hintText: '{"v":1,"url":"https://...","code":"..."}',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (dialogErr != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    dialogErr!,
                    style: TextStyle(
                      color: Theme.of(ctx).colorScheme.error,
                      fontSize: 12,
                    ),
                  ),
                ],
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('取消'),
              ),
              FilledButton(
                onPressed: () {
                  try {
                    final parsed = PairingQrPayload.parse(
                      ctrl.text,
                      allowLoopbackHttp: widget.allowLoopbackHttp,
                    );
                    Navigator.pop(ctx, parsed);
                  } on FormatException catch (e) {
                    setDialogState(() => dialogErr = e.message);
                  } catch (_) {
                    setDialogState(() => dialogErr = '格式无效，请检查内容。');
                  }
                },
                child: const Text('确认'),
              ),
            ],
          ),
        );
      },
    );
    ctrl.dispose();
    if (res != null && mounted && !_handled) {
      _handled = true;
      Navigator.of(context).pop(res);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: const Text('扫码连接电脑'),
        actions: [
          IconButton(
            tooltip: '切换闪光灯',
            icon: const Icon(Icons.flash_on_outlined),
            onPressed: () => _scannerController?.toggleTorch(),
          ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                MobileScanner(
                  key: ValueKey(_retryEpoch),
                  controller: _scannerController,
                  onDetect: (capture) {
                    for (final barcode in capture.barcodes) {
                      final raw = barcode.rawValue;
                      if (raw != null && raw.trim().isNotEmpty) {
                        _handleRawValue(raw);
                        break;
                      }
                    }
                  },
                  errorBuilder: (context, error) {
                    return Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.no_photography_outlined,
                              size: 48,
                              color: scheme.error,
                            ),
                            const SizedBox(height: 12),
                            Text(
                              '无法开启相机（${error.errorCode.name}）',
                              style: Theme.of(context).textTheme.titleMedium,
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 8),
                            const Text(
                              '请在系统设置中授予猫猫糕「相机」权限后再重试，也可使用下方手动输入。',
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 16),
                            Wrap(
                              spacing: 8,
                              children: [
                                FilledButton.icon(
                                  onPressed: () {
                                    setState(() {
                                      _retryEpoch += 1;
                                      _errorText = null;
                                      _initScanner();
                                    });
                                  },
                                  icon: const Icon(Icons.refresh),
                                  label: const Text('重试权限'),
                                ),
                                OutlinedButton(
                                  onPressed: _openManualInputDialog,
                                  child: const Text('粘贴配对内容'),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
                IgnorePointer(
                  child: Center(
                    child: Container(
                      width: 220,
                      height: 220,
                      decoration: BoxDecoration(
                        border: Border.all(color: scheme.primary, width: 2.5),
                        borderRadius: BorderRadius.circular(18),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_errorText != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(
                        _errorText!,
                        style: TextStyle(color: scheme.error, fontSize: 13),
                        textAlign: TextAlign.center,
                      ),
                    ),
                  const Text(
                    '请对准 Windows 猫猫糕「设置 → 连接手机」中的配对二维码',
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    onPressed: _openManualInputDialog,
                    icon: const Icon(Icons.paste_outlined),
                    label: const Text('无相机时粘贴配对内容'),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
