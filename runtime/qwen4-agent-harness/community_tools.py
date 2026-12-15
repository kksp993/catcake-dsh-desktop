"""Expose only the anonymous public readers, never the upstream account tools."""

import asyncio
import logging
import os
import re
from ipaddress import IPv6Address
from typing import Annotated, Literal
from urllib.parse import parse_qs, urlsplit

from linux_do_mcp.main import hot_topic, latest_topic
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field
from xiaoheihe_mcp.client import XiaoheiheClient
from xiaoheihe_mcp.config import XiaoheiheConfig
from xiaoheihe_mcp.models import GameModel, PostDetail, PostSummary


server = FastMCP("community", log_level="WARNING")
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("mcp.client.streamable_http").setLevel(logging.WARNING)
READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False)
ResultLimit = Annotated[int, Field(ge=1, le=10)]


def normalize_httpx_no_proxy() -> None:
    # Older desktop processes can pass [::1], which HTTPX parses as a bad port.
    for variable in ("NO_PROXY", "no_proxy"):
        original = os.environ.get(variable)
        if not original or "[" not in original:
            continue
        entries = original.split(",")
        for index, entry in enumerate(entries):
            match = re.fullmatch(r"\[([^\]]+)\](?::([0-9]+))?", entry.strip())
            if not match:
                continue
            address, port = match.groups()
            try:
                IPv6Address(address)
            except ValueError:
                continue
            # A port-specific exclusion needs a scheme to keep its scope in HTTPX.
            entries[index] = f"all://[{address}]:{port}" if port else address
        normalized = ",".join(entries)
        if normalized != original:
            os.environ[variable] = normalized


def get_wechat_article_url(raw_url: str) -> str | None:
    if len(raw_url) > 2048 or not raw_url.startswith("https://mp.weixin.qq.com/"):
        return None
    article = urlsplit(raw_url)
    if re.fullmatch(r"/s/[A-Za-z0-9_-]+", article.path):
        return article._replace(query="", fragment="").geturl()
    if article.path == "/s":
        parameters = parse_qs(article.query)
        if {"__biz", "mid", "idx", "sn"}.issubset(parameters):
            return article._replace(fragment="").geturl()
    return None


def iter_search_records(text_blocks: list[str]):
    for block in text_blocks:
        # Exa may pack several results into a single MCP text block.
        for record in re.split(r"\n---\n+(?=Title:)", block.replace("\r\n", "\n").strip()):
            header, _, highlights = record.partition("\nHighlights:")
            fields = dict(re.findall(r"^(Title|URL|Author|Published):[ \t]*(.+)$", header, re.MULTILINE))
            title = fields.get("Title", "").strip()
            if not title:
                continue
            result = {
                "title": title[:240],
                "url": fields.get("URL", "").strip(),
                "snippet": " ".join(highlights.split())[:400],
            }
            for label, key in (("Author", "author"), ("Published", "published")):
                value = fields.get(label, "").strip()
                if value and value != "N/A":
                    result[key] = value[:120]
            yield result


def parse_wechat_articles(text_blocks: list[str], limit: int) -> list[dict]:
    articles = {}
    for article in iter_search_records(text_blocks):
        url = get_wechat_article_url(article["url"])
        if url and url not in articles:
            articles[url] = {**article, "url": url}
            if len(articles) == limit:
                break
    return list(articles.values())


async def call_exa(tool_name: str, arguments: dict, failure_message: str) -> list[str]:
    try:
        async with asyncio.timeout(10), streamable_http_client("https://mcp.exa.ai/mcp") as streams:
            async with ClientSession(streams[0], streams[1]) as session:
                await session.initialize()
                response = await session.call_tool(tool_name, arguments)
    except (TimeoutError, ExceptionGroup) as error:
        raise ValueError(failure_message) from error
    if response.isError:
        raise ValueError(failure_message)
    return [block.text for block in response.content if block.type == "text"]


async def search_public_index(site: str, query: str, limit: int, failure_message: str) -> list[str]:
    keywords = " ".join(query.split())
    if not keywords:
        raise ValueError("Supply non-blank public keywords.")
    return await call_exa("web_search_exa", {
        "query": f"site:{site} {keywords}", "numResults": limit,
    }, failure_message)


@server.tool(annotations=READ_ONLY)
async def wechat_article_search(
    query: Annotated[str, Field(min_length=1, max_length=160)], limit: ResultLimit = 5,
) -> dict:
    """Search public WeChat Official Account articles via Exa. Public keywords only. Snippets are not full texts."""
    blocks = await search_public_index(
        "mp.weixin.qq.com", query, limit, "WeChat index unavailable. Try web_call search.run with platform=wechat.",
    )
    articles = parse_wechat_articles(blocks, limit)
    return {
        "source": "Exa public index",
        "status": "results" if articles else "no_usable_article_links",
        "articles": articles,
    }


class PublicConfig(XiaoheiheConfig):
    # Upstream normally loads personal sessions and an optional external command.
    def _load_file(self) -> None:
        pass

    def _load_env(self) -> None:
        self.native_signer = False
        self.timeout = 8.0


@server.tool(annotations=READ_ONLY)
async def linuxdo_topics(board: Literal["latest", "hot"] = "latest", limit: ResultLimit = 8) -> list[dict]:
    """List Linux.do latest or hot topics only. For any specific discussion use linuxdo_search instead."""
    fetch_topics = latest_topic if board == "latest" else hot_topic
    response = await fetch_topics(page=0, per_page=limit)
    if "error" in response or not isinstance(response.get("topics"), list):
        raise ValueError("Linux.do public feed unavailable. Use linuxdo_search for keywords, not live rankings.")
    return response["topics"][:limit]


def get_linuxdo_topic_id(url: str) -> int | None:
    # In /t/123/4 the second number is a reply, not the topic ID.
    match = re.fullmatch(
        r"https://linux\.do/t/(?:(?![0-9]+/)[^/?#\s]+/)?([1-9][0-9]{0,14})(?:/[0-9]+)?/?(?:[?#].*)?", url,
    )
    return int(match.group(1)) if match else None


@server.tool(annotations=READ_ONLY)
async def linuxdo_search(
    query: Annotated[str, Field(min_length=1, max_length=160)], limit: ResultLimit = 6,
) -> dict:
    """Search Linux.do (L站) discussions via Exa using public keywords. Read results with linuxdo_topic(topic_id)."""
    blocks = await search_public_index(
        "linux.do", query, limit, "Linux.do index unavailable. Try web_search with site:linux.do.",
    )
    topics = {}
    for result in iter_search_records(blocks):
        topic_id = get_linuxdo_topic_id(result["url"])
        if topic_id and topic_id not in topics:
            topics[topic_id] = {**result, "topic_id": topic_id, "url": f"https://linux.do/t/topic/{topic_id}"}
            if len(topics) == limit:
                break
    return {
        "source": "Exa public index; snippets only",
        "status": "results" if topics else "no_usable_topic_links",
        "topics": list(topics.values()),
    }


@server.tool(annotations=READ_ONLY)
async def linuxdo_topic(topic_id: Annotated[int, Field(gt=0, lt=10**15)]) -> dict:
    """Read a public Linux.do (L站) topic and available replies via Exa. Snapshot may be incomplete or outdated."""
    url = f"https://linux.do/t/topic/{topic_id}"
    failure = "No readable Linux.do snapshot. Do not present search snippets as verified posts."
    blocks = await call_exa("web_fetch_exa", {"urls": [url], "maxCharacters": 12000}, failure)
    for block in blocks:
        header, _, text = block.replace("\r\n", "\n").strip().partition("\n\n")
        returned_url = re.search(r"^URL: (\S+)$", header, re.MULTILINE)
        if not returned_url or get_linuxdo_topic_id(returned_url.group(1)) != topic_id or not text.strip():
            continue
        title = header.splitlines()[0].removeprefix("# ").strip()
        if not title or re.search(r"just a moment|attention required|access denied|请稍候|验证您是真人", title, re.I):
            continue
        return {
            "source": "Exa public snapshot; may omit replies or recent edits",
            "topic_id": topic_id,
            "url": url,
            "title": title[:240],
            "text": text.strip()[:12000],
        }
    raise ValueError(failure)


@server.tool(annotations=READ_ONLY)
async def xiaoheihe_search(
    query: Annotated[str, Field(min_length=1, max_length=160)],
    kind: Literal["post", "game"] = "post",
    limit: ResultLimit = 6,
) -> list[dict]:
    """Search public Xiaoheihe (小黑盒) community posts or games by keyword."""
    async with asyncio.timeout(10), XiaoheiheClient(PublicConfig()) as client:
        if kind == "game":
            results = await client.game_search(query, limit=limit)
            return [GameModel.from_api(game).model_dump() for game in results["games"][:limit]]
        results = await client.general_search(query, limit=limit)
    summaries = []
    for item in results["items"]:
        if not isinstance(item, dict):
            continue
        post = PostSummary.from_api(item.get("info"))
        if post.id:
            summaries.append({
                "id": post.id,
                "title": post.title,
                "created_at": post.created_at,
                "url": post.share_url,
                "snippet": (post.description or post.content)[:400],
            })
            if len(summaries) == limit:
                break
    return summaries


@server.tool(annotations=READ_ONLY)
async def xiaoheihe_post(post_id: Annotated[int, Field(gt=0)], limit: ResultLimit = 6) -> dict:
    """Read a public Xiaoheihe post and a sample of replies using its numeric search result ID."""
    async with asyncio.timeout(10), XiaoheiheClient(PublicConfig()) as client:
        response = await client.post_detail(post_id, limit=limit)
    # The public API returns replies alongside the link; the model expects them inside it.
    post_data = response["link"].copy()
    if "comment" in response:
        post_data["comment"] = response["comment"]
    detail = PostDetail.from_api(post_data)
    if detail.post.id != post_id:
        raise ValueError("No matching public post returned.")
    body_text = detail.post.content or detail.post.description
    return {
        "id": post_id,
        "title": detail.post.title,
        "url": detail.post.share_url,
        "created_at": detail.post.created_at,
        "text": body_text[:10000],
        "body_text_available": bool(body_text.strip()),
        "comments": [
            {"text": comment.content[:800], "created_at": comment.created_at}
            for comment in detail.comments[:limit]
        ],
    }


if __name__ == "__main__":
    normalize_httpx_no_proxy()
    server.run(transport="stdio")
