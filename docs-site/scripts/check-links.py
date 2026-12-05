"""Validate local document, asset and fragment links in the rendered site."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from xml.etree import ElementTree
import re
import sys


class Document(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.links = []
        self.ids = set()
        self.canonical = None
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical = attrs.get("href")
        for key in ("href", "src"):
            if attrs.get(key):
                self.links.append(attrs[key])


root = Path("dist").resolve()
docs = {p: Document(p) for p in root.rglob("*.html")}
home = docs[root / "index.html"].canonical
if not home:
    sys.exit("Homepage has no canonical URL")
origin = urlsplit(home).netloc
count = 0
errors = []
for path, doc in docs.items():
    base = urljoin(home, str(path.relative_to(root)))
    for link in doc.links:
        url = urlsplit(urljoin(base, link))
        if url.scheme not in {"http", "https"} or url.netloc != origin:
            continue
        count += 1
        target = (root / unquote(url.path).lstrip("/")).resolve()
        if target.is_dir():
            target /= "index.html"
        if not target.is_relative_to(root) or not target.is_file():
            errors.append((path.relative_to(root), link))
        elif url.fragment and target in docs and unquote(url.fragment) not in docs[target].ids:
            errors.append((path.relative_to(root), link))
if errors:
    for path, link in errors:
        print(f"{path} -> {link}")
    sys.exit(1)
print(f"Checked {count} internal links and asset references across {len(docs)} HTML files.")

# Static endpoints are outside the navigation tree. Check that they enumerate
# the same canonical pages, including when the site is built for another host.
canonical = {doc.canonical for doc in docs.values() if doc.canonical}
sitemap_url = urljoin(home, "sitemap-index.xml")
if f"Sitemap: {sitemap_url}" not in (root / "robots.txt").read_text().splitlines():
    sys.exit("robots.txt must point to the configured sitemap")


def locations(xml):
    return [node.text for node in ElementTree.parse(xml).iterfind(".//{*}loc")]


indexed = set()
for sitemap in locations(root / "sitemap-index.xml"):
    if urlsplit(sitemap).netloc != origin:
        sys.exit("Sitemap points outside the site")
    indexed.update(locations(root / urlsplit(sitemap).path.lstrip("/")))
if indexed != canonical:
    sys.exit("Sitemap and HTML canonical URLs differ")
for name, prefix in [("llms.txt", "-"), ("llms-full.txt", "##")]:
    corpus = (root / name).read_text(encoding="utf-8")
    links = re.findall(r"^" + prefix + r" \[[^\n]+?\]\((https?://[^)]+)\)", corpus, re.M)
    if set(links) != canonical:
        sys.exit(f"{name} and HTML canonical URLs differ")
print(f"Verified robots.txt, sitemap and both text indexes for {len(canonical)} canonical pages.")

# Pages reads header rules from the root of the published directory.
rules = (root / "_headers").read_text().splitlines()
start = rules.index("/*") + 1
headers = {}
for line in rules[start:]:
    if line.startswith("/"):
        break
    if line.strip() and not line.lstrip().startswith("#"):
        if not line.startswith((" ", "\t")):
            sys.exit("Expected an indented Pages header")
        key, value = line.strip().split(": ", 1)
        headers[key.lower()] = value
directives = [d.strip() for d in headers.get("content-security-policy", "").split(";")]
if "frame-ancestors 'none'" not in directives:
    sys.exit("Expected a site-wide frame-ancestors policy")
if headers.get("x-frame-options") != "DENY":
    sys.exit("Expected a site-wide X-Frame-Options policy")
if headers.get("referrer-policy") != "strict-origin-when-cross-origin":
    sys.exit("Expected the docs referrer policy")
if headers.get("permissions-policy") != "camera=(), microphone=(), geolocation=()":
    sys.exit("Expected the docs permissions policy")
