"""Offline checks for community MCP search records and indexed topic snapshots."""

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime" / "qwen4-agent-harness"))
import community_tools


class CommunityIndexTests(unittest.IsolatedAsyncioTestCase):
    async def test_httpx_starts_with_legacy_ipv6_exclusions_and_keeps_proxy_scope(self):
        for variable in ("NO_PROXY", "no_proxy"):
            with self.subTest(variable=variable), patch.dict(os.environ):
                os.environ.pop("no_proxy", None)
                os.environ.pop("NO_PROXY", None)
                os.environ[variable] = "localhost,127.0.0.1, [::1] ,example.org,[2001:db8::1]:8443"
                os.environ["HTTPS_PROXY"] = "http://127.0.0.1:8080"
                community_tools.normalize_httpx_no_proxy()
                self.assertEqual(os.environ[variable], "localhost,127.0.0.1,::1,example.org,all://[2001:db8::1]:8443")
                self.assertEqual(os.environ["HTTPS_PROXY"], "http://127.0.0.1:8080")
                async with httpx.AsyncClient():
                    pass  # Client construction alone used to raise InvalidURL, without any network I/O.

    async def test_topic_search_filters_unrelated_urls_and_merges_replies(self):
        records = [
            "Title: unrelated\nURL: https://linux.do.example/t/topic/1",
            "Title: user\nURL: https://linux.do/u/123",
            "Title: discussion\nURL: https://linux.do/t/topic/123?tl=en\nHighlights:\nfirst post",
            "Title: reply\nURL: https://linux.do/t/123/4",
            "Title: page two\nURL: https://linux.do/t/topic/123?page=2",
            "Title: another\nURL: https://linux.do/t/slug/456/7#reply",
        ]
        with patch.object(community_tools, "call_exa", return_value=["\n---\n\n".join(records)]) as search:
            result = await community_tools.linuxdo_search("  Python   SQLite ")
        self.assertEqual(search.await_args.args[1]["query"], "site:linux.do Python SQLite")
        self.assertEqual([topic["topic_id"] for topic in result["topics"]], [123, 456])
        self.assertEqual(result["topics"][0]["snippet"], "first post")
        self.assertEqual(result["topics"][0]["url"], "https://linux.do/t/topic/123")

    async def test_no_usable_topics_does_not_report_a_hit(self):
        with patch.object(community_tools, "call_exa", return_value=["No results"]) as search:
            with self.assertRaises(ValueError):
                await community_tools.linuxdo_search("  ")
            search.assert_not_awaited()
            result = await community_tools.linuxdo_search("example")
        self.assertEqual(result["status"], "no_usable_topic_links")

    async def test_snapshot_requires_matching_topic_and_readable_content(self):
        with patch.object(community_tools, "call_exa") as fetch:
            for block in [
                "# Another\nURL: https://linux.do/t/topic/124\n\nwrong topic",
                "# Just a moment...\nURL: https://linux.do/t/topic/123\n\nverification",
                "# Empty\nURL: https://linux.do/t/topic/123\n\n",
            ]:
                fetch.return_value = [block]
                with self.assertRaises(ValueError):
                    await community_tools.linuxdo_topic(123)
            fetch.return_value = ["# Topic\r\nURL: https://linux.do/t/topic/123\r\n\r\npost\r\n\r\nreply"]
            snapshot = await community_tools.linuxdo_topic(123)
        self.assertEqual(fetch.await_args.args[1]["urls"], ["https://linux.do/t/topic/123"])
        self.assertEqual(snapshot["text"], "post\n\nreply")
        self.assertIn("snapshot", snapshot["source"])

    def test_shared_record_parser_preserves_wechat_article_metadata(self):
        articles = community_tools.parse_wechat_articles([
            "Title: Thread\nURL: https://linux.do/t/topic/123\n---\n"
            "Title: Article\nURL: https://mp.weixin.qq.com/s/example?tracking=1\n"
            "Author: Writer\nPublished: N/A\nHighlights:\narticle preview",
        ], 2)
        self.assertEqual(articles, [{
            "title": "Article", "url": "https://mp.weixin.qq.com/s/example",
            "author": "Writer", "snippet": "article preview",
        }])


if __name__ == "__main__":
    unittest.main()
