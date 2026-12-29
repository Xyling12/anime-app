"""Разбор только переданных текстов Markdown. Файлы и ссылки не открывает."""
import json
import re
import sys
from html.parser import HTMLParser
from urllib.parse import urlsplit, unquote

from markdown_it import MarkdownIt


class ExplicitAnchors(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if value and (name == "id" or (tag == "a" and name == "name")):
                self.ids.add(value)


def parse(text):
    tokens = parser.parse(text)
    links = []
    anchors = ExplicitAnchors()
    slugs = set()
    for i, block in enumerate(tokens):
        if block.type == "html_block":
            anchors.feed(block.content)
        if block.type != "inline":
            continue
        if i and tokens[i - 1].type == "heading_open":
            title = "".join(t.content for t in block.children if t.type in ("text", "code_inline"))
            base = re.sub(r"[^\w\- ]", "", title.lower()).replace(" ", "-")
            slug, suffix = base, 0
            while slug in slugs:
                suffix += 1
                slug = f"{base}-{suffix}"
            slugs.add(slug)
        for t in block.children:
            if t.type == "html_inline":
                anchors.feed(t.content)
            if t.type != "link_open":
                continue
            url = urlsplit(t.attrGet("href"))
            if not url.scheme and not url.netloc and (url.path or url.fragment):
                links.append([unquote(url.path), unquote(url.fragment)])
    return {"links": links, "anchors": sorted(slugs | anchors.ids)}


parser = MarkdownIt("commonmark").enable("table")
documents = json.loads(sys.stdin.buffer.read().decode("utf-8"))
json.dump([parse(text) for text in documents], sys.stdout, ensure_ascii=True)
