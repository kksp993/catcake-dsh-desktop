import 'package:cat_pet_mobile/remote/remote_markdown.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('nested lists indent progressively and do not swallow following blocks', (tester) async {
    const md = '''
1. 第一层 A
   - 第二层 A1
     - 第三层 A1a
   - 第二层 A2
2. 第一层 B
10. 第一层 C

## 后续标题

正文段落
''';
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(child: RemoteMarkdownView(markdown: md)),
        ),
      ),
    );
    await tester.pump();

    double x(String text) => tester.getTopLeft(find.text(text)).dx;

    final l1 = x('第一层 A');
    final l2 = x('第二层 A1');
    final l3 = x('第三层 A1a');
    expect(l2, greaterThan(l1 + 8), reason: 'level 2 must be indented relative to level 1');
    expect(l3, greaterThan(l2 + 8), reason: 'level 3 must be indented relative to level 2');
    expect(x('第二层 A2'), closeTo(l2, 0.5));
    expect(x('第一层 B'), closeTo(l1, 0.5));

    // Content after the list renders as its own heading/paragraph and is not nested into the last item.
    expect(find.text('后续标题'), findsOneWidget);
    expect(find.text('正文段落'), findsOneWidget);
    expect(x('后续标题'), lessThan(l1));
    expect(x('正文段落'), lessThan(l1));
  });

  testWidgets('bullet lists nested under ordered items keep relative depth', (tester) async {
    const md = '- 外层\n    - 内层 4 空格\n        - 更内层 8 空格\n- 外层二';
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: RemoteMarkdownView(markdown: md))),
    );
    await tester.pump();
    final a = tester.getTopLeft(find.text('外层')).dx;
    final b = tester.getTopLeft(find.text('内层 4 空格')).dx;
    final c = tester.getTopLeft(find.text('更内层 8 空格')).dx;
    expect(b, greaterThan(a + 8));
    expect(c, greaterThan(b + 8));
    expect(tester.getTopLeft(find.text('外层二')).dx, closeTo(a, 0.5));
  });
}
