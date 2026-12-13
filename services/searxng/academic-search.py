"""Read-only MCP for public scholarly metadata; does not fetch paper PDFs."""

import json
import logging
import os
import threading
import time
import xml.etree.ElementTree as element_tree
from urllib.parse import quote

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations


server = FastMCP("academic-search")
logging.getLogger("httpx").setLevel(logging.WARNING)
read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=True)
atom = "{http://www.w3.org/2005/Atom}"
arxiv_namespace = "{http://arxiv.org/schemas/atom}"
max_response_bytes = 2 * 1024 * 1024
arxiv_request_lock = threading.Lock()
last_arxiv_request = 0.0


def bound_query(query: str, limit: int) -> tuple[str, int]:
    cleaned_query = " ".join(query.split())
    if not cleaned_query or len(cleaned_query) > 300:
        raise ValueError("Enter a search query between 1 and 300 characters.")
    return cleaned_query, max(1, min(limit, 10))


def compact_text(text: str | None, maximum: int = 750) -> str:
    return " ".join((text or "").split())[:maximum]


def request_metadata(
    provider: str,
    endpoint: str,
    params: dict,
    headers: dict | None = None,
    key_name: str | None = None,
) -> bytes:
    try:
        with httpx.Client(timeout=httpx.Timeout(15, connect=6), follow_redirects=False) as client:
            with client.stream(
                "GET", endpoint, params=params,
                headers={"User-Agent": "LocalAcademicSearchMCP/1.0", **(headers or {})},
            ) as response:
                if response.status_code != 200:
                    hint = f" Configure {key_name} if needed." if key_name else ""
                    raise RuntimeError(f"{provider} returned HTTP {response.status_code}.{hint}")
                response_body = bytearray()
                for chunk in response.iter_bytes(chunk_size=65536):
                    response_body.extend(chunk)
                    if len(response_body) > max_response_bytes:
                        raise RuntimeError(f"{provider} response exceeded 2 MiB.")
                return bytes(response_body)
    except httpx.RequestError:
        raise RuntimeError(f"Could not reach {provider}; retry or use another index.") from None


def package_results(provider: str, records: list[dict]) -> dict:
    return {"source": provider, "count": len(records), "results": records}


@server.tool(annotations=read_only)
def search_arxiv(query: str, limit: int = 5) -> dict:
    """Search arXiv preprints by text or Atom syntax (e.g. ti:"attention" AND cat:cs.CL)."""
    global last_arxiv_request
    search_text, page_size = bound_query(query, limit)
    supported_prefixes = ("all:", "ti:", "au:", "abs:", "cat:", "id:", "doi:", "submittedDate:")
    if not search_text.lstrip("(").startswith(supported_prefixes):
        search_text = 'all:"' + search_text.replace('"', "") + '"'
    with arxiv_request_lock:
        time.sleep(max(0, 3 - (time.monotonic() - last_arxiv_request)))
        last_arxiv_request = time.monotonic()
        response_body = request_metadata("arXiv", "https://export.arxiv.org/api/query", {
            "search_query": search_text, "max_results": page_size,
        })
    root = element_tree.fromstring(response_body)
    records = []
    for entry in root.findall(f"{atom}entry"):
        title = compact_text(entry.findtext(f"{atom}title"))
        if title == "Error":
            raise RuntimeError("arXiv rejected the search query.")
        records.append({
            "title": title,
            "url": entry.findtext(f"{atom}id"),
            "doi": entry.findtext(f"{arxiv_namespace}doi"),
            "published": (entry.findtext(f"{atom}published") or "")[:10],
            "authors": [author.findtext(f"{atom}name") for author in entry.findall(f"{atom}author")[:12]],
            "abstract_excerpt": compact_text(entry.findtext(f"{atom}summary")),
        })
    return package_results("arXiv", records)


def format_crossref_record(record: dict) -> dict:
    publication = record.get("published") or record.get("issued") or {}
    date_parts = (publication.get("date-parts") or [[]])[0]
    authors = [
        " ".join(filter(None, (author.get("given"), author.get("family")))) or author.get("name")
        for author in record.get("author", [])[:12]
    ]
    return {
        "title": next(iter(record.get("title") or []), None),
        "doi": record.get("DOI"), "url": record.get("URL"),
        "venue": next(iter(record.get("container-title") or []), None),
        "year": date_parts[0] if date_parts else None,
        "authors": authors, "type": record.get("type"),
        "citation_count": record.get("is-referenced-by-count"),
    }


@server.tool(annotations=read_only)
def search_crossref(query: str, limit: int = 5, venue: str = "") -> dict:
    """Search Crossref bibliographic metadata and DOIs; optionally match a journal or proceedings title."""
    search_text, page_size = bound_query(query, limit)
    params = {
        "query.bibliographic": search_text, "rows": page_size,
        "select": "DOI,URL,title,container-title,published,author,type,is-referenced-by-count",
    }
    if venue.strip():
        params["query.container-title"] = compact_text(venue, 200)
    response_body = request_metadata("Crossref", "https://api.crossref.org/works", params)
    records = json.loads(response_body)["message"]["items"]
    return package_results("Crossref", [format_crossref_record(record) for record in records])


@server.tool(annotations=read_only)
def lookup_doi(doi: str) -> dict:
    """Resolve an exact DOI to author, year, venue, and publisher link using Crossref."""
    doi_value = doi.strip().removeprefix("https://doi.org/")
    if not doi_value.startswith("10.") or "/" not in doi_value or len(doi_value) > 300:
        raise ValueError("Enter a DOI such as 10.1038/nature14539.")
    endpoint = "https://api.crossref.org/works/" + quote(doi_value, safe="/")
    response_body = request_metadata("Crossref", endpoint, {})
    return package_results("Crossref", [format_crossref_record(json.loads(response_body)["message"])])


@server.tool(annotations=read_only)
def search_openalex(query: str, limit: int = 5, from_year: int | None = None) -> dict:
    """Search OpenAlex works and return venue, citation counts and known open-access links."""
    search_text, page_size = bound_query(query, limit)
    params = {
        "search": search_text, "per-page": page_size,
        "select": "id,doi,display_name,publication_year,authorships,primary_location,cited_by_count,open_access",
    }
    if from_year is not None:
        if not 1000 <= from_year <= 2100:
            raise ValueError("from_year must be between 1000 and 2100.")
        params["filter"] = f"from_publication_date:{from_year}-01-01"
    if access_key := os.getenv("OPENALEX_API_KEY", "").strip():
        params["api_key"] = access_key
    response_body = request_metadata(
        "OpenAlex", "https://api.openalex.org/works", params, key_name="OPENALEX_API_KEY",
    )
    records = []
    for work in json.loads(response_body)["results"]:
        location = work.get("primary_location") or {}
        records.append({
            "title": work.get("display_name"), "doi": work.get("doi"), "url": work.get("id"),
            "venue": (location.get("source") or {}).get("display_name"),
            "year": work.get("publication_year"), "citation_count": work.get("cited_by_count"),
            "open_access_url": (work.get("open_access") or {}).get("oa_url"),
            "authors": [
                (authorship.get("author") or {}).get("display_name")
                for authorship in work.get("authorships", [])[:12]
            ],
        })
    return package_results("OpenAlex", records)


@server.tool(annotations=read_only)
def search_semantic_scholar(query: str, limit: int = 5) -> dict:
    """Search Semantic Scholar. Anonymous requests can receive HTTP 429; an API key is optional."""
    search_text, page_size = bound_query(query, limit)
    access_key = os.getenv("SEMANTIC_SCHOLAR_API_KEY", "").strip()
    headers = {"x-api-key": access_key} if access_key else {}
    response_body = request_metadata(
        "Semantic Scholar", "https://api.semanticscholar.org/graph/v1/paper/search",
        {"query": search_text, "limit": page_size,
         "fields": "title,year,venue,authors,url,externalIds,citationCount,openAccessPdf"},
        headers, key_name="SEMANTIC_SCHOLAR_API_KEY",
    )
    records = []
    for paper in json.loads(response_body).get("data", []):
        records.append({
            "title": paper.get("title"), "url": paper.get("url"),
            "doi": (paper.get("externalIds") or {}).get("DOI"),
            "venue": paper.get("venue"), "year": paper.get("year"),
            "citation_count": paper.get("citationCount"),
            "open_access_url": (paper.get("openAccessPdf") or {}).get("url"),
            "authors": [author.get("name") for author in paper.get("authors", [])[:12]],
        })
    return package_results("Semantic Scholar", records)


if __name__ == "__main__":
    server.run(transport="stdio")
