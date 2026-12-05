#!/usr/bin/env python3
"""Scan a working tree or outgoing Git objects without echoing matched data."""

import argparse
from bisect import bisect_left
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
EMAIL = re.compile(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}\b", re.I)
UUID = r"(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])"
SEP = r"""[\s'"`:=./_-]{1,16}"""
HOST = r"[\w-]{1,63}\."
RULES = {
    "run-host": HOST + r"run\.app\b",
    "project-host": HOST + r"(?:appspot\.com|firebaseapp\.com|firebaseio\.com|web\.app|"
                           r"cloudfunctions\.net|supabase\.(?:co|in)|workers\.dev|pages\.dev)\b",
    "gcp-project": r"\bgen-lang-client-[\w-]+",
    "gcp-number": r"(?:projects?/|project(?:[_ -]?(?:number|id))?" + SEP + r")\d{6,12}\b",
    "account-id": r"(?:account|zone)(?:[_ -]?id)?" + SEP + r"[0-9a-f]{32}\b",
    "user-id": r"(?:user(?:[_ -]?id)?|uid)" + SEP + r"(?!0{8}-0{4}-[04]000-[08]000-0{10}\d{2}\b)"
               r"(?:[a-z0-9_-]{28}|" + UUID + r")(?![a-z0-9_-])",
    "numeric-id": r"(?:user|account)[_ -]?id" + SEP + r"\d{6,20}(?![\w-])",
    "project-ref": r"(?:project[_ -]?ref|supabase(?:[_ -]?ref)?|\bref)" + SEP + r"[a-z0-9]{20}\b",
}
RULES = {key: re.compile(value, re.I) for key, value in RULES.items()}
# Project IDs are lowercase. Match literal assignments and resource paths, not variable names.
PROJECT = re.compile(r"""(?i:(?:\bprojects/(?!workspace/packages/\*)|(?:--project|\b(?:gcp|google(?:_cloud)?)[_-]?project(?:[_-]?id)?|
                         project[_-]?id)["']?\s*[:=]\s*["']?))
                         ([a-z][a-z0-9-]{4,28}[a-z0-9])(?![\w.(-])""", re.X)
EXAMPLE_PROJECTS = {"test-project", "example-project", "your-project-id", "demo-goodbrief-local",
                    "offline-goodbrief-test"}
COMPRESSED_SQL = re.compile(r"\.sql\.(?:gz|bz2|xz|zst|zip)$", re.I)
DUMP = re.compile(r"(?:\.(?:dump|pgdump|pg_dump|backup|bak|sqlite3?|db)|(?:^|[._-])(?:dump|backup|pg_dump)(?:[._-].*)?\.sql)"
                  r"(?:\.(?:gz|bz2|xz|zst|zip))?$", re.I)


def forbidden(path):
    path = path.lower()
    parts = path.split("/")
    return ("/adapters/personal/" in f"/{path}/"
            or (path + "/").startswith(("scripts/personal/", "docs/internal/"))
            or path == "infra/edge-worker/deployment.json"
            or any(p.startswith(".env") and p != ".env.example" for p in parts)
            or bool(DUMP.search(parts[-1]) or COMPRESSED_SQL.search(parts[-1]))
            or ("dumps" in parts[:-1] and parts[-1].endswith(".sql")))


def database_dump(path, data):
    if data.startswith(b"PGDMP"):
        return True
    header = data[:2048].splitlines()
    if any(line.startswith(b"-- MySQL dump") for line in header):
        return True
    if b"-- PostgreSQL database dump" not in header:
        return False
    # The checked-in schema was exported with pg_dump --schema-only.
    return path != "tools/dev/schema.sql" or bool(re.search(
        rb"^(?:COPY |INSERT INTO |-- Data for Name:)", data, re.M | re.I))


def text_views(data):
    # Preserve ASCII inside binary blobs, and scan wide text with and without a BOM.
    try:
        yield data.decode("utf-8")
    except UnicodeDecodeError:
        yield data.decode("utf-8", "replace")
        yield data.decode("latin-1")
    if b"\0" in data:
        for encoding in ("utf-16-le", "utf-16-be", "utf-32-le", "utf-32-be"):
            yield data.decode(encoding, "replace").lstrip("\ufeff")


def contextual_matches(value):
    for rule, pattern in RULES.items():
        for match in pattern.finditer(value):
            yield match.end(), rule
    for match in PROJECT.finditer(value):
        if match[1] not in EXAMPLE_PROJECTS:
            yield match.end(), "gcp-project"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


COMMIT_POLICY = HERE.parents[1] / "security/commit-identities.json"
TRAILER = re.compile(r"^[ \t]*(signed-off-by|co-authored-by)[ \t]*:[ \t]*([^\n]*)", re.I | re.M | re.ASCII)
IDENTITY = re.compile(r"([^<>\r\n]+) <([^<>\s]+)>")


def commit_policy():
    rows = json.loads(COMMIT_POLICY.read_text(encoding="utf-8"))
    if not isinstance(rows, dict) or set(rows) != {"project", "dependabot", "github_committer", "dependabot_signoff"}:
        raise ValueError
    identities = {}
    for role, row in rows.items():
        if not isinstance(row, list) or len(row) != 3 or not all(isinstance(v, str) and v for v in row):
            raise ValueError
        name, local, domain = row
        identities[role] = (name, local + "@" + domain)
    return identities


class Scanner:
    def __init__(self):
        self.commit_policy = commit_policy()
        self.identities = set()
        for row in (HERE / "neutral-identities.txt").read_text(encoding="utf-8").splitlines():
            if row and not row.startswith("#"):
                name, address_hash = row.rsplit("\t", 1)
                if not name or not re.fullmatch("[a-f0-9]{64}", address_hash):
                    raise ValueError
                self.identities.add((name, address_hash))
        if not self.identities:
            raise ValueError
        self.public_mail = {address for _, address in self.identities}
        self.extra = []
        if "GB_DENY_FILE" in os.environ:
            deny_file = Path(os.environ["GB_DENY_FILE"])
            if not deny_file.is_file():
                raise ValueError
            self.extra = [line.casefold() for line in deny_file.read_text(encoding="utf-8").splitlines()
                          if line.strip()]
            if not self.extra:
                raise ValueError
        self.found = False

    def line_rules(self, value, docs, email_text=None):
        email_text = value if email_text is None else email_text
        if "@" in email_text:
            for m in EMAIL.finditer(email_text):
                # Quotes and punctuation can be valid local-part characters, too.
                address = m[0].lower()
                for markup in ("**", "'"):
                    if address.startswith(markup) and email_text[m.end():].startswith(markup):
                        address = address[len(markup):]
                domain = address.split("@")[-1]
                if (domain == "example.com" or domain.endswith((".example.com", ".example", ".test", ".invalid"))
                        or digest(address) in self.public_mail):
                    continue
                yield "email"
                break
        if docs and re.search(UUID, value, re.I):
            yield "docs-uuid"
        if self.extra:
            folded = value.casefold()
            if any(literal in folded for literal in self.extra):
                yield "extra-literal"

    def matches(self, value, docs=False, email_text=None):
        yield from self.line_rules(value, docs, email_text)
        for _, rule in contextual_matches(value):
            yield rule

    def report(self, location, field, rules):
        for rule in sorted(set(rules)):
            self.found = True
            print(f"{location}:{field}:{rule}")

    def file(self, path, data):
        docs = path.startswith(("docs/", "docs-site/")) or path.lower().endswith((".md", ".rst"))
        rules = set(self.matches(path, docs))
        # A filename can itself be the finding, or contain terminal control characters.
        safe = path if not rules and path.isascii() and path.isprintable() and ":" not in path else "<redacted-path>"
        if forbidden(path):
            rules.add("forbidden-path")
        self.report(safe, 0, rules)
        hits = set()
        for content in text_views(data):
            content = content.replace("\r\n", "\n").replace("\r", "\n")
            lines = content.split("\n")
            ends = []
            offset = 0
            for line, value in enumerate(lines, 1):
                offset += len(value) + 1
                ends.append(offset)
                hits.update((line, rule) for rule in self.line_rules(value, docs))
            # Find contextual values across line breaks and report the value's line.
            for end, rule in contextual_matches(content):
                hits.add((bisect_left(ends, end) + 1, rule))
        if database_dump(path, data):
            hits.add((1, "database-dump"))
        for line, rule in sorted(hits):
            self.report(safe, line, [rule])

    def tagger(self, oid, identity):
        match = re.fullmatch(r"(.+) <([^<>]+)> -?\d+ [+-]\d{4}", identity)
        rules = set(self.matches(identity))
        if not match or (match[1], digest(match[2].lower())) not in self.identities:
            rules.add("identity")
        self.report(oid, "tagger", rules)

    def commit_finding(self, oid, field):
        self.found = True
        print(f"{oid}:{field}")

    def commit_header(self, oid, key, raw, allowed):
        header = re.fullmatch(r"(.+) -?\d+ [+-]\d{4}", raw)
        pair = IDENTITY.fullmatch(header[1]) if header else None
        if not pair:
            self.commit_finding(oid, key)
            return None
        name, address = pair.groups()
        if (name, address) not in allowed:
            known_name = any(n == name for n, _ in allowed)
            if not known_name:
                self.commit_finding(oid, key + ".name")
            if known_name or all(a != address for _, a in allowed):
                self.commit_finding(oid, key + ".email")
        # The exact pair check covers email. Preserve the other privacy rules.
        if any(self.matches(raw, email_text="")):
            self.commit_finding(oid, key)
        return name, address

    def commit_metadata(self, oid, fields, message):
        roles = self.commit_policy
        authors = (roles["project"], roles["dependabot"])
        author = self.commit_header(oid, "author", fields.get(b"author", ""), authors)
        is_dependabot = author == roles["dependabot"]
        committers = (*authors, roles["github_committer"]) if is_dependabot else (roles["project"],)
        self.commit_header(oid, "committer", fields.get(b"committer", ""), committers)

        findings = set()
        for view in text_views(message):
            view = view.replace("\r\n", "\n").replace("\r", "\n")
            for trailer in TRAILER.finditer(view):
                key = trailer[1].lower()
                allowed = authors
                if is_dependabot and key == "signed-off-by":
                    allowed += (roles["dependabot_signoff"],)
                pair = IDENTITY.fullmatch(trailer[2].rstrip(" \t"))
                # Continuation text belongs to this trailer and changes its value.
                continued = view.startswith(("\n ", "\n\t"), trailer.end())
                if not pair or pair.groups() not in allowed or continued:
                    findings.add(key)
            # Trailer lines have already had their entire value checked as a pair.
            if any(self.matches(view, email_text=TRAILER.sub("", view))):
                findings.add("message")
        for field in sorted(findings):
            self.commit_finding(oid, field)


def tree(scanner, root):
    def raise_error(error):
        raise error

    for directory, dirs, files in os.walk(root, onerror=raise_error):
        if ".git" in dirs:
            dirs.remove(".git")
        for name in list(dirs):
            if (Path(directory) / name).is_symlink():
                dirs.remove(name)
                files.append(name)
        for name in sorted(files):
            if name == ".git":
                continue
            path = Path(directory) / name
            mode = path.lstat().st_mode
            if stat.S_ISLNK(mode):
                data = os.fsencode(os.readlink(path))
            elif stat.S_ISREG(mode):
                data = path.read_bytes()
            else:
                raise ValueError
            scanner.file(path.relative_to(root).as_posix(), data)


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args],
                                   stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                   env={**os.environ, "GIT_GRAFT_FILE": os.devnull})


def object_id(ref):
    oid = git("rev-parse", "--verify", "--end-of-options", ref + "^{object}").decode().strip()
    if not OID.fullmatch(oid):
        raise ValueError
    return oid


def metadata(scanner, oid, kind):
    raw = git("cat-file", kind, oid)
    headers, message = raw.split(b"\n\n", 1)
    fields = {}
    for line in headers.split(b"\n"):
        key, _, value = line.partition(b" ")
        if key in (b"author", b"committer", b"tagger", b"tag", b"object"):
            if key in fields:
                if kind == "commit" and key in (b"author", b"committer"):
                    fields[key] = ""  # Ambiguous header, including any further duplicates.
                    continue
                raise ValueError
            fields[key] = value.decode("utf-8", "replace")
    if kind == "commit":
        scanner.commit_metadata(oid, fields, message)
    else:
        scanner.tagger(oid, fields[b"tagger"])
        scanner.report(oid, "message", (rule for view in text_views(message) for rule in scanner.matches(view)))
        scanner.report(oid, "tag", scanner.matches(fields[b"tag"]))
        if not OID.fullmatch(fields[b"object"]):
            raise ValueError
        return fields[b"object"]


def scan_range(scanner, revisions, refs):
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise ValueError
    base, sep, tip = revisions.rpartition("..")
    if "..." in revisions or ".." in base or (sep and not base) or not tip:
        raise ValueError
    oid = object_id(tip)
    for ref in refs:
        scanner.report(oid, "ref", scanner.matches(ref))
    while git("cat-file", "-t", oid).strip() == b"tag":
        oid = metadata(scanner, oid, "tag")
    tip = object_id(oid + "^{commit}")
    selection = object_id(base + "^{commit}") + ".." + tip if base else tip
    seen = set()
    for commit in git("rev-list", selection, "--").decode().splitlines():
        metadata(scanner, commit, "commit")
        changes = git("diff-tree", "--no-commit-id", "--root", "-m", "-r", "--no-renames",
                      "--no-abbrev", "--raw", "-z", "--ignore-submodules=none", "--diff-filter=ACMT", commit, "--")
        entries = changes.split(b"\0")
        if entries.pop() or len(entries) % 2:
            raise ValueError
        for header, name in zip(entries[::2], entries[1::2]):
            _, mode, _, blob, _ = header.split()
            if mode not in (b"100644", b"100755", b"120000"):
                raise ValueError  # A gitlink does not contain the referenced files.
            if (name, blob) not in seen:
                scanner.file(os.fsdecode(name), git("cat-file", "blob", blob))
                seen.add((name, blob))


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "Invalid scanner arguments. Use --help for usage.\n")


def main():
    parser = Arguments(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("tree").add_argument("root", nargs="?", default=".", type=Path)
    history = modes.add_parser("range")
    history.add_argument("revisions", metavar="[BASE..]TIP")
    history.add_argument("--ref", action="append", default=[])
    args = parser.parse_args()
    try:
        scanner = Scanner()
        if args.mode == "tree":
            tree(scanner, args.root)
        else:
            scan_range(scanner, args.revisions, args.ref)
        return int(scanner.found)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        print("Privacy scan incomplete.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
