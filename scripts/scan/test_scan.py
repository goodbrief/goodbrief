import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import scan


SCRIPTS = Path(__file__).resolve().parents[1]
ROLE = "maintainer@example.com"
FAKE = "@".join(("fixture", "mail.localhost"))
BOT = "dependabot[bot]"
BOT_EMAIL = "49699333+dependabot[bot]" + "@" + "users.noreply.github.com"
WEB_EMAIL = "noreply" + "@" + "github.com"
SUPPORT = "support" + "@" + "github.com"
HOST = ".".join(("fixture", "run", "app"))
ZERO = "0" * 40


class RulesTest(unittest.TestCase):
    def setUp(self):
        self.scanner = scan.Scanner()

    def test_cloud_resources(self):
        cases = [
            (HOST, "run-host"), ("fixture." + "appspot.com", "project-host"),
            ("gen-lang-" + "client-fixture", "gcp-project"),
            ("projectId: " + "fixture-project", "gcp-project"),
            ("projects/" + "fixture-project", "gcp-project"),
            ("project_number=" + "1" * 12, "gcp-number"),
            ("projects/" + "1" * 12, "gcp-number"),
            ("zone_id: " + "a" * 32, "account-id"),
            ("accountId: " + "b" * 32, "account-id"),
            ("user_id: " + "c" * 28, "user-id"),
            ("uid: " + "c" * 28, "user-id"),
            ("user_id: " + "3" * 8, "numeric-id"),
            ("project_ref: " + "d" * 20, "project-ref"),
        ]
        for value, rule in cases:
            with self.subTest(rule=rule):
                self.assertIn(rule, self.scanner.matches(value))

    def test_public_addresses_and_docs_uuid(self):
        for value in [ROLE, "a@example.test", "a@sub.example.com", "a@example.invalid"]:
            self.assertEqual([], list(self.scanner.matches(value)))
        uuid = "-".join(["a" * 8, "b" * 4, "c" * 4, "d" * 4, "e" * 12])
        self.assertEqual([], list(self.scanner.matches(uuid)))
        self.assertIn("docs-uuid", self.scanner.matches(uuid, docs=True))

    def test_forbidden_paths(self):
        paths = ["adapters/personal/x", "src/feature/adapters/personal/x", "scripts/personal/x",
                 "docs/internal/x", "infra/edge-worker/deployment.json", ".env", "api/.env.local",
                 ".env.example.old", "db/latest.dump", "backup.sql.gz", "tmp/copy.sqlite3"]
        for path in paths:
            self.assertTrue(scan.forbidden(path), path)
        for path in ["api/.env.example", "tools/dev/schema.sql", "docs/internal-review.md",
                     "infra/edge-worker/deployment.example.json", "scripts/personalize.py"]:
            self.assertFalse(scan.forbidden(path), path)


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        self.clean = tempfile.TemporaryDirectory()
        self.addCleanup(self.clean.cleanup)
        self.root = Path(self.clean.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.env = {key: value for key, value in os.environ.items()
                    if not key.startswith(("GIT_", "GB_DENY_FILE"))}
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="GoodBrief", GIT_AUTHOR_EMAIL=ROLE,
                        GIT_COMMITTER_NAME="GoodBrief", GIT_COMMITTER_EMAIL=ROLE)
        self.git("init", "-q", "-b", "fixture")
        self.base = self.commit()

    def run_cmd(self, *args, stdin=None, **env):
        return subprocess.run(args, cwd=self.repo, input=stdin, capture_output=True,
                              text=True, env={**self.env, **env})

    def git(self, *args, **env):
        result = self.run_cmd("git", *args, **env)
        self.assertEqual(result.returncode, 0, "synthetic Git operation failed")
        return result.stdout.strip()

    def commit(self, message="fixture", **env):
        self.git("add", "-A")
        self.git("commit", "--allow-empty", "-qm", message, **env)
        return self.git("rev-parse", "HEAD")

    def cli(self, *args, **env):
        return self.run_cmd(sys.executable, "-B", SCRIPTS / "scan/scan.py", *args, **env)

    def test_planted_findings_in_removed_commit(self):
        path = self.repo / "docs/internal/fixture.md"
        path.parent.mkdir(parents=True)
        path.write_text("Contact " + FAKE)
        bad = self.commit(GIT_AUTHOR_NAME="Fixture")
        path.unlink()
        self.commit()
        result = self.cli("range", self.base + "..HEAD")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(set(result.stdout.splitlines()), {
            "docs/internal/fixture.md:0:forbidden-path", "docs/internal/fixture.md:1:email",
            bad + ":author.name"})
        self.assertEqual(result.stderr, "")

    def assert_fields(self, result, fields):
        self.assertEqual(result.returncode, int(bool(fields)))
        self.assertEqual(sorted(result.stdout.splitlines()), sorted(fields))
        self.assertEqual(result.stderr, "")

    def test_exact_pairs_bot_roles_and_redaction(self):
        bot = dict(GIT_AUTHOR_NAME=BOT, GIT_AUTHOR_EMAIL=BOT_EMAIL,
                   GIT_COMMITTER_NAME="GitHub", GIT_COMMITTER_EMAIL=WEB_EMAIL)
        self.commit(f"update\n\nSigned-off-by: {BOT} <{SUPPORT}>", **bot)
        self.commit(f"credit\n\nCo-authored-by: GoodBrief <{ROLE}>")
        self.assert_fields(self.cli("range", self.base + "..HEAD"), [])

        wrong = self.commit(GIT_AUTHOR_NAME="Fixture", GIT_AUTHOR_EMAIL=FAKE,
                            GIT_COMMITTER_NAME="GitHub", GIT_COMMITTER_EMAIL=WEB_EMAIL)
        mixed = self.commit(GIT_AUTHOR_EMAIL=BOT_EMAIL, GIT_COMMITTER_EMAIL="other@example.com")
        hosted = self.commit("update\n\nSigned-off-by: " + BOT + " <" + SUPPORT + ">")
        self.assert_fields(self.cli("range", self.base + "..HEAD"), [
            wrong + ":" + key for key in ("author.name", "author.email", "committer.name", "committer.email")
        ] + [mixed + ":author.email", mixed + ":committer.email", hosted + ":signed-off-by"])

    def test_all_identity_trailers_and_intermediate_commits(self):
        bad = self.commit(f"topic\n\nSigned-off-by: GoodBrief <{ROLE}>\n"
                          f"sIgNeD-oFf-By: Fixture <{FAKE}>\n"
                          "co-authored-BY: GoodBrief <other@example.com>")
        malformed = self.commit("topic\n\nSigned-off-by: missing address")
        continued = self.commit(f"topic\n\nCo-authored-by: GoodBrief <{ROLE}>\n extra text")
        clean = self.commit()
        self.assert_fields(self.cli("range", self.base + ".." + clean), [
            bad + ":signed-off-by", bad + ":co-authored-by",
            malformed + ":signed-off-by", continued + ":co-authored-by"])
        self.assert_fields(self.cli("range", continued + ".." + clean), [])

    def test_bot_address_remains_private_in_ordinary_message(self):
        bad = self.commit("update " + SUPPORT + f"\n\nSigned-off-by: {BOT} <{SUPPORT}>",
                          GIT_AUTHOR_NAME=BOT, GIT_AUTHOR_EMAIL=BOT_EMAIL)
        self.assert_fields(self.cli("range", self.base + "..HEAD"), [bad + ":message"])

    def test_merge_headers_and_each_parent_branch(self):
        self.git("switch", "-qc", "side")
        side = self.commit(GIT_AUTHOR_NAME="Fixture")
        self.git("switch", "-q", "fixture")
        base = self.commit("mainline")
        self.git("merge", "--no-ff", "-m", "merge\n\nCo-authored-by: malformed", "side",
                 GIT_COMMITTER_EMAIL=FAKE)
        merge = self.git("rev-parse", "HEAD")
        self.assert_fields(self.cli("range", base + "..HEAD"), [
            side + ":author.name", merge + ":committer.email", merge + ":co-authored-by"])

    def test_fast_forward_preflight(self):
        self.install_hook()
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        good = self.commit()
        helper = SCRIPTS / "check-ff-landing.sh"
        self.assert_fields(self.run_cmd(helper, self.base, good), [])
        self.assertNotEqual(self.run_cmd(helper, good, good).returncode, 0)
        bad = self.commit(GIT_COMMITTER_EMAIL=FAKE)
        self.assertNotEqual(self.run_cmd(helper, self.base, bad).returncode, 0)
        self.git("update-ref", "refs/remotes/origin/main", good)
        self.assert_fields(self.run_cmd(helper, good, bad), [bad + ":committer.email"])

    def test_tree_redaction_encodings_and_line_numbers(self):
        secret = "synthetic phrase"
        deny = self.root / "deny"
        deny.write_text(secret.upper() + "\n")
        (self.repo / FAKE).write_text("ok")
        (self.repo / secret).write_text(secret)
        (self.repo / "wide").write_bytes(("heading\n" + HOST).encode("utf-16-be"))
        (self.repo / "context").write_text('project_number:\n  "' + "2" * 12 + '"')
        (self.repo / "link").symlink_to(self.root / "outside")
        (self.root / "outside").write_text(FAKE)  # Symlink targets stay outside the scan.
        result = self.cli("tree", ".", GB_DENY_FILE=str(deny))
        self.assertEqual(result.returncode, 1)
        self.assertEqual(set(result.stdout.splitlines()), {
            "<redacted-path>:0:email", "<redacted-path>:0:extra-literal",
            "<redacted-path>:1:extra-literal", "wide:2:run-host", "context:2:gcp-number"})
        self.assertEqual(result.stderr, "")

    def test_dump_formats_and_schema_only_exception(self):
        marker = b"-- PostgreSQL database dump\n"
        self.assertTrue(scan.database_dump("export.sql", b"--\n" + marker))
        self.assertTrue(scan.database_dump("snapshot", b"PGDMP" + bytes(20)))
        self.assertFalse(scan.database_dump("tools/dev/schema.sql", marker))
        self.assertTrue(scan.database_dump("tools/dev/schema.sql", marker + b"COPY example FROM stdin;"))

    def test_history_uses_original_objects(self):
        (self.repo / "note").write_text(FAKE)
        original = self.commit()
        (self.repo / "note").unlink()
        clean = self.commit()
        self.git("replace", original, self.base)
        (self.repo / ".git/info/grafts").write_text(clean + "\n")
        result = self.cli("range", "HEAD")
        self.assertEqual(result.returncode, 1)
        self.assertIn("note:1:email", result.stdout)

    def test_extra_literal_in_metadata_and_ref(self):
        deny = self.root / "deny"
        deny.write_text("fIxTuRe")
        self.commit("fixture message", GIT_COMMITTER_NAME="FIXTURE")
        result = self.cli("range", self.base + "..HEAD", "--ref=refs/heads/fixture",
                          GB_DENY_FILE=str(deny))
        self.assertEqual(result.returncode, 1)
        self.assertIn(":ref:extra-literal", result.stdout)
        fields = {line.split(":", 1)[1] for line in result.stdout.splitlines()}
        self.assertEqual(fields, {"message", "ref:extra-literal", "committer", "committer.name"})
        self.assertNotIn("fixture", (result.stdout + result.stderr).lower())

    def test_nested_and_lightweight_tags(self):
        self.git("tag", "-a", "inner", "-m", FAKE, GIT_COMMITTER_NAME="Fixture")
        self.git("tag", "-a", "outer", "inner", "-m", "clean")
        result = self.cli("range", self.base + "..outer")
        self.assertEqual(result.returncode, 1)
        self.assertIn(":message:email", result.stdout)
        self.assertIn(":tagger:identity", result.stdout)
        self.assertNotIn(FAKE, result.stdout)
        self.git("tag", "light")
        self.assertEqual(self.cli("range", "light").returncode, 0)

    def test_merge_resolution_is_scanned(self):
        self.git("switch", "-qc", "side")
        (self.repo / "side").touch()
        self.commit()
        self.git("switch", "-q", "fixture")
        (self.repo / "mainline").touch()
        base = self.commit()
        self.git("merge", "--no-commit", "side")
        (self.repo / "resolution").write_text(FAKE)
        self.commit()
        result = self.cli("range", base + "..HEAD")
        self.assertEqual(result.returncode, 1)
        self.assertIn("resolution:1:email", result.stdout)

    def test_incomplete_is_distinct_and_redacted(self):
        for result in [self.cli("range", FAKE), self.cli("tree", str(self.root / FAKE)),
                       self.cli("tree", ".", GB_DENY_FILE=str(self.root / FAKE))]:
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, "")
            self.assertEqual(result.stderr, "Privacy scan incomplete.\n")
        self.git("tag", "blob", self.git("hash-object", "-w", "--stdin"))
        self.assertEqual(self.cli("range", "blob").returncode, 2)
        (self.repo / ".git/shallow").write_text(self.base + "\n")
        self.assertEqual(self.cli("range", "HEAD").returncode, 2)

    def install_hook(self):
        (self.repo / "security").mkdir()
        shutil.copy2(scan.COMMIT_POLICY, self.repo / "security/commit-identities.json")
        shutil.copytree(SCRIPTS / "hooks", self.repo / "scripts/hooks")
        shutil.copytree(SCRIPTS / "scan", self.repo / "scripts/scan",
                        ignore=shutil.ignore_patterns("__pycache__"))
        (self.repo / "scripts/scan-secrets.sh").write_text(
            'echo "$@" >> .git/gitleaks-calls\nexit "${STUB_EXIT:-0}"\n')
        self.assertEqual(self.run_cmd(SCRIPTS / "hooks/install.sh").returncode, 0)
        self.assertEqual(self.git("config", "--local", "core.hooksPath"), "scripts/hooks")

    def hook(self, tuples, **env):
        return self.run_cmd(self.repo / "scripts/hooks/pre-push", stdin=tuples, **env)

    def test_hook_new_branch_force_tag_and_deletion(self):
        self.install_hook()
        self.commit("install hooks")
        self.git("switch", "-qc", "old")
        old = self.commit()
        self.git("switch", "-q", "fixture")
        tip = self.commit("replacement")
        self.git("tag", "-a", "release", "-m", "clean")
        tag = self.git("rev-parse", "release")
        tuples = (f"HEAD {tip} refs/heads/new {ZERO}\nHEAD {tip} refs/heads/old {old}\n"
                  f"refs/tags/release {tag} refs/tags/release {ZERO}\n"
                  f"(delete) {ZERO} refs/heads/deleted {old}\n")
        self.assertEqual(self.hook(tuples).returncode, 0)
        lines = (self.repo / ".git/gitleaks-calls").read_text().splitlines()
        self.assertEqual(len(lines), 3)
        for line, selection in zip(lines, [tip, old + ".." + tip, tag]):
            self.assertTrue(line.endswith(" " + selection + " ."))
            self.assertTrue(line.startswith("git --log-opts="))

    def test_push_to_local_receiver(self):
        self.install_hook()
        if os.environ.get("GB_TEST_PINNED_GITLEAKS") == "1":
            shutil.copy2(SCRIPTS / "scan-secrets.sh", self.repo / "scripts/scan-secrets.sh")
            shutil.copy2(SCRIPTS.parent / ".gitleaks.toml", self.repo / ".gitleaks.toml")
        tip = self.commit("public scanner fixture")
        receiver = self.root / "receiver.git"
        self.git("init", "--bare", "-q", str(receiver))
        self.git("remote", "add", "receiver", str(receiver))
        self.git("push", "receiver", "HEAD:refs/heads/probe")
        self.git("tag", "-a", "probe-tag", "-m", "neutral fixture")
        self.git("push", "receiver", "refs/tags/probe-tag")
        path = self.repo / "scripts/personal/probe.txt"
        path.parent.mkdir()
        path.write_text(FAKE)
        self.commit(GIT_AUTHOR_NAME="Fixture")
        path.unlink()
        self.commit()
        result = self.run_cmd("git", "push", "receiver", "HEAD:refs/heads/probe")
        self.assertNotEqual(result.returncode, 0)
        output = result.stdout + result.stderr
        for rule in [":forbidden-path", ":email", ":author.name"]:
            self.assertIn(rule, output)
        self.assertNotIn(FAKE, output)
        self.assertEqual(self.git("--git-dir", str(receiver), "rev-parse", "refs/heads/probe"), tip)
        self.git("push", "receiver", ":refs/tags/probe-tag")

        if os.environ.get("GB_TEST_PINNED_GITLEAKS") == "1":
            self.git("switch", "-qc", "secret-probe", tip)
            token = "ghp_" + hashlib.sha256(b"synthetic fixture").hexdigest()[:36]
            (self.repo / "probe.txt").write_text(token)
            self.commit()
            (self.repo / "probe.txt").unlink()
            self.commit()
            result = self.run_cmd("git", "push", "receiver", "HEAD:refs/heads/probe")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Gitleaks blocked", result.stderr)
            self.assertNotIn(token, result.stdout + result.stderr)

            # Git can write to stderr even when its log command returns success.
            # Gitleaks must not accept a partial read of that log as a clean scan.
            shim = self.root / "bin"
            shim.mkdir()
            (shim / "git").write_text(
                '#!/bin/sh\nprintf "fixture warning\\n" >&2\nexec "$TEST_GIT" "$@"\n')
            (shim / "git").chmod(0o755)
            result = self.run_cmd("bash", "scripts/scan-secrets.sh", "git",
                                  "--log-opts=" + tip, ".", TEST_GIT=shutil.which("git"),
                                  PATH=str(shim) + os.pathsep + self.env["PATH"])
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("fixture warning", result.stderr)

    def test_hook_blocks_findings_and_tool_errors(self):
        self.install_hook()
        pair = f"HEAD {self.base} refs/heads/check {ZERO}\n"
        self.assertNotEqual(self.hook(pair, STUB_EXIT="2").returncode, 0)
        (self.repo / ".git/gitleaks-calls").unlink()
        bad = self.commit(FAKE)
        self.assertNotEqual(self.hook(f"HEAD {bad} refs/heads/check {self.base}\n").returncode, 0)
        for invalid in ["truncated", pair.replace(self.base, "f" * 40), pair.rstrip() + " extra"]:
            self.assertNotEqual(self.hook(invalid).returncode, 0)
        self.assertFalse((self.repo / ".git/gitleaks-calls").exists())


if __name__ == "__main__":
    unittest.main()
