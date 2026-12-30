"""Regression tests for skills/toy/scripts/toy_doctor.py (standard library only).

Run from the repository root:

    python3 -m unittest discover -s tests -p 'test_*.py' -v

Every case builds a throwaway package in a temp directory and runs the doctor
CLI on it; nothing is uploaded and no Toy command is executed.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

DOCTOR = Path(__file__).resolve().parents[1] / "skills" / "toy" / "scripts" / "toy_doctor.py"
FINGERPRINTS = json.loads(
    (Path(__file__).parent / "fixtures" / "content-fingerprints.json").read_text(encoding="utf-8")
)

# 8-byte signature + IHDR header (16x16): enough for the doctor's image sniffing.
PNG = bytes(
    [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16]
)


def page(head: str = "", body: str = "") -> str:
    return f"<!doctype html><html><head><title>t</title>{head}</head><body>{body}</body></html>"


class DoctorCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def package(self, files: dict[str, str | bytes], name: str = "pkg") -> Path:
        base = self.root / name
        for rel, data in files.items():
            target = base / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            if isinstance(data, bytes):
                target.write_bytes(data)
            else:
                target.write_text(data, encoding="utf-8")
        return base

    def doctor(self, target: Path) -> tuple[int, dict]:
        proc = subprocess.run(
            [sys.executable, str(DOCTOR), str(target), "--json"],
            capture_output=True,
            text=True,
            timeout=60,
        )
        return proc.returncode, json.loads(proc.stdout)

    @staticmethod
    def errors(report: dict) -> list[str]:
        return [f["message"] for f in report["findings"] if f["severity"] == "ERROR"]

    def assert_passes(self, target: Path) -> None:
        code, report = self.doctor(target)
        self.assertEqual(self.errors(report), [])
        self.assertTrue(report["ok"])
        self.assertEqual(code, 0)

    def assert_blocks(self, target: Path, pattern: str) -> None:
        code, report = self.doctor(target)
        errors = self.errors(report)
        self.assertNotEqual(code, 0)
        self.assertFalse(report["ok"])
        self.assertTrue(any(pattern in message for message in errors), errors)


class ValidReferences(DoctorCase):
    def test_query_only_link(self) -> None:
        self.assert_passes(self.package({"index.html": page(body='<a href="?page=1">q</a>')}))

    def test_self_links(self) -> None:
        self.assert_passes(self.package({"index.html": page(body='<a href=".">a</a><a href="./">b</a><a href="./?x=1">c</a>')}))

    def test_directory_link(self) -> None:
        self.assert_passes(
            self.package({"index.html": page(body='<a href="./sub/">d</a>'), "sub/index.html": page()})
        )

    def test_commented_out_references(self) -> None:
        body = '<!-- <script src="/assets/unused.js"></script> --><!--\n<img src="missing.png">\n-->'
        self.assert_passes(self.package({"index.html": page(body=body)}))

    def test_base_relative_reference(self) -> None:
        self.assert_passes(
            self.package({"index.html": page(head='<base href="./sub/">', body='<script src="app.js"></script>'), "sub/app.js": "1"})
        )

    def test_file_type_base_resolves_against_its_directory(self) -> None:
        self.assert_passes(
            self.package(
                {"index.html": page(head='<base href="sub/page.html">', body='<script src="app.js"></script>'), "sub/app.js": "1"}
            )
        )

    def test_base_in_nested_document_is_relative_to_that_document(self) -> None:
        self.assert_passes(
            self.package(
                {
                    "index.html": page(),
                    "game/index.html": page(head='<base href="./assets/">', body='<img src="a.png">'),
                    "game/assets/a.png": PNG,
                }
            )
        )

    def test_external_base_makes_relative_references_remote(self) -> None:
        self.assert_passes(
            self.package({"index.html": page(head='<base href="https://cdn.example.com/x/">', body='<img src="a.png">')})
        )

    def test_entity_encoded_path(self) -> None:
        self.assert_passes(self.package({"index.html": page(body='<img src="a&amp;b.png">'), "a&b.png": PNG}))

    def test_srcset_with_data_uri(self) -> None:
        body = '<img src="x.png" srcset="data:image/png;base64,iVBORw0KGgo=,AAAA 1x, x.png 2x">'
        self.assert_passes(self.package({"index.html": page(body=body), "x.png": PNG}))

    def test_srcset_with_comma_in_query(self) -> None:
        self.assert_passes(
            self.package({"index.html": page(body='<img src="b.png" srcset="b.png?w=1,2 1x">'), "b.png": PNG})
        )

    def test_srcset_with_multiple_spaces(self) -> None:
        body = '<img src="a.png" srcset="a.png  1x,   b.png\t2x">'
        self.assert_passes(self.package({"index.html": page(body=body), "a.png": PNG, "b.png": PNG}))

    def test_single_html_file(self) -> None:
        single = self.root / "toy.html"
        single.write_text(page(body='<a href="?page=1">q</a><a href="./">h</a>'), encoding="utf-8")
        self.assert_passes(single)

    def test_zip_package(self) -> None:
        archive = self.root / "toy.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("index.html", page(head='<base href="./sub/">', body='<script src="app.js"></script><a href="?x=1">q</a>'))
            zf.writestr("sub/app.js", "1")
        self.assert_passes(archive)


class StillBlocked(DoctorCase):
    def test_root_relative_resource(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(body='<script src="/assets/app.js"></script>')}), "root-relative"
        )

    def test_root_relative_resource_next_to_a_comment(self) -> None:
        body = '<!-- note --><script src="/assets/app.js"></script>'
        self.assert_blocks(self.package({"index.html": page(body=body)}), "root-relative")

    def test_missing_relative_resource(self) -> None:
        self.assert_blocks(self.package({"index.html": page(body='<img src="missing.png">')}), "missing.png")

    def test_missing_resource_under_base(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(head='<base href="./sub/">', body='<script src="gone.js"></script>'), "sub/app.js": "1"}),
            "sub/gone.js",
        )

    def test_missing_srcset_candidate(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(body='<img src="a.png" srcset="a.png 1x, b.png 2x">'), "a.png": PNG}), "b.png"
        )

    def test_entity_decoded_path_that_does_not_exist(self) -> None:
        self.assert_blocks(self.package({"index.html": page(body='<img src="a&amp;b.png">')}), "a&b.png")

    def test_root_relative_reference_under_external_base(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(head='<base href="https://cdn.example.com/">', body='<img src="/a.png">')}),
            "root-relative",
        )

    def test_root_relative_base(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(head='<base href="/">', body='<script src="app.js"></script>'), "app.js": "1"}),
            "root-relative <base href>",
        )

    def test_root_relative_inline_style_url(self) -> None:
        self.assert_blocks(
            self.package({"index.html": page(body='<div style="background:url(&quot;/bg.png&quot;)"></div>')}), "root-relative"
        )

    def test_missing_entry(self) -> None:
        code, report = self.doctor(self.package({"other.html": page()}))
        self.assertNotEqual(code, 0)
        self.assertFalse(report["ok"])
        self.assertTrue(self.errors(report))

    def test_oversized_entry(self) -> None:
        big = page(body="a" * (1024 * 1024 + 1))
        code, report = self.doctor(self.package({"index.html": big}))
        self.assertNotEqual(code, 0)
        self.assertFalse(report["ok"])
        self.assertTrue(self.errors(report))


class ReferencePrivacy(DoctorCase):
    def test_diagnostics_omit_url_queries_and_fragments(self) -> None:
        target = self.package({
            "index.html": page(
                head='<base href="/assets/?key=PRIVATE_BASE">',
                body=(
                    '<img src="missing.png?sig=PRIVATE_IMAGE&amp;v=1#PRIVATE_ANCHOR">'
                    '<script src="/app.js#PRIVATE_SCRIPT"></script>'
                    '<a href="../other.htm?key=PRIVATE_LINK">link</a>'
                    '<img src="escaped.png%3Fsig=PRIVATE_ENCODED">'
                ),
            ),
            "style.css": "body { background: url(tile.png?key=PRIVATE_CSS) }",
        })
        code, report = self.doctor(target)
        self.assertEqual(code, 1)
        self.assertFalse(report["ok"])
        errors = "\n".join(self.errors(report))
        for path in ("/assets/", "missing.png", "/app.js", "escaped.png", "tile.png"):
            self.assertIn(path, errors)
        self.assertTrue(any(f["severity"] == "WARN" and "../other.htm" in f["message"]
                            for f in report["findings"]))
        self.assertNotIn("PRIVATE_", json.dumps(report))


class NormalizedZipMembers(DoctorCase):
    def zip_package(self, entries: list[tuple[str, str]]) -> Path:
        archive = self.root / "toy.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            for name, data in entries:
                zf.writestr(name, data)
        return archive

    def test_dot_prefixed_entry(self) -> None:
        archive = self.zip_package([
            ("./index.html", page(body='<script src="scripts/app.js"></script>')),
            ("./scripts/app.js", "const ready = true;"),
        ])
        self.assert_passes(archive)

    def test_backslash_resource(self) -> None:
        archive = self.zip_package([
            ("index.html", page(head='<link rel="stylesheet" href="assets/app.css">')),
            (r"assets\app.css", "body { color: red; }"),
        ])
        self.assert_passes(archive)

    def test_normalized_path_segments(self) -> None:
        archive = self.zip_package([
            ("assets/../index.html", page(body='<script src="assets/app.js"></script>')),
            ("assets//app.js", "const ready = true;"),
        ])
        self.assert_passes(archive)

    def test_normalized_entry_still_blocks_missing_resource(self) -> None:
        archive = self.zip_package([
            ("./index.html", page(body='<script src="missing.js"></script>')),
        ])
        self.assert_blocks(archive, "missing.js")

    def test_duplicate_canonical_entries_keep_last(self) -> None:
        with self.assertWarnsRegex(UserWarning, "Duplicate name: 'index.html'"):
            archive = self.zip_package([
                ("index.html", page(body='<script src="missing.js"></script>')),
                ("index.html", page()),
            ])
        self.assert_passes(archive)

    def test_canonical_entry_keeps_priority_over_normalized_alias(self) -> None:
        archive = self.zip_package([
            ("index.html", page()),
            ("./index.html", page(body='<script src="missing.js"></script>')),
        ])
        self.assert_passes(archive)

    def test_small_alias_does_not_hide_an_oversized_entry(self) -> None:
        archive = self.zip_package([
            ("index.html", page(body="a" * (1024 * 1024))),
            ("./index.html", page()),
        ])
        self.assert_blocks(archive, "over the 1 MB limit")


class CacheReuseWarnings(DoctorCase):
    def assert_passes_without_findings(self, target: Path) -> None:
        code, report = self.doctor(target)
        self.assertEqual(code, 0, report)
        self.assertEqual(report, {"ok": True, "findings": []})

    def cache_warning(self, target: Path) -> str:
        code, report = self.doctor(target)
        self.assertEqual(code, 0, report)
        self.assertTrue(report["ok"], report)
        self.assertEqual(len(report["findings"]), 1, report)
        finding = report["findings"][0]
        self.assertEqual(finding["severity"], "WARN")
        self.assertIn("内容指纹", finding["message"])
        return finding["message"]

    def test_root_toy_spec_keeps_its_fixed_name(self) -> None:
        files = {"index.html": page(), "toy.json": '{"schemaVersion":1}'}
        self.assert_passes_without_findings(self.package(files))
        message = self.cache_warning(self.package({**files, "assets/toy.json": "{}"}))
        self.assertIn("1 个非 HTML 资源", message)
        self.assertIn("assets/toy.json", message)

    def test_one_hashed_asset_does_not_hide_unfingerprinted_assets(self) -> None:
        message = self.cache_warning(self.package({
            "index.html": page(
                head='<script src="assets/index-Ct-l33m_.js"></script><script src="game.js"></script>'
            ),
            "assets/index-Ct-l33m_.js": "console.log(1)",
            "game.js": "console.log(2)",
        }))
        self.assertIn("1 个非 HTML 资源", message)
        self.assertIn("game.js", message)
        self.assertNotIn("index-Ct-l33m_", message)
        self.assertIn("本地", message)

    def test_query_version_is_not_content_hash(self) -> None:
        message = self.cache_warning(self.package({
            "index.html": page(body='<script src="game.js?v=20261228"></script>'),
            "game.js": "console.log(1)",
        }))
        self.assertIn("game.js", message)
        self.assertIn("?v=", message)

    def test_large_image_without_scripts_still_warns(self) -> None:
        message = self.cache_warning(self.package({
            "index.html": page(body='<img src="hero.png">'),
            "hero.png": PNG + b"0" * (1024 * 1024),
        }))
        self.assertIn("hero.png (1.0 MiB)", message)

    def test_unfingerprinted_assets_warn_individually(self) -> None:
        for i, name in enumerate(FINGERPRINTS["unfingerprinted"]):
            with self.subTest(name=name):
                target = self.package({"index.html": page(), name: "x"}, name=f"pkg-{i}")
                self.assertIn(name, self.cache_warning(target))

    def test_auxiliary_files_count_but_follow_regular_assets_in_zip(self) -> None:
        archive = self.root / "toy.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("index.html", page(body='<a href="robots.txt">file</a>'))
            zf.writestr("config.json", "{}")
            for name in ("docs/ReadMe.MD", "LICENSE", "robots.txt", "build-info.json"):
                zf.writestr(name, "data")
        message = self.cache_warning(archive)
        self.assertIn("5 个非 HTML 资源", message)
        self.assertIn("合计 18 B", message)
        self.assertIn("包括 config.json (2 B)", message)
        self.assertIn("robots.txt", message)

    def test_missing_auxiliary_reference_still_blocks(self) -> None:
        missing = self.package({"index.html": page(body='<a href="robots.txt">file</a>')})
        self.assert_blocks(missing, "robots.txt")

    def test_large_source_maps_count_but_do_not_displace_scripts(self) -> None:
        message = self.cache_warning(self.package({
            "index.html": page(),
            "game.js": "1",
            **{f"chunk-{i}.js.map": b"x" * 1048576 for i in range(5)},
        }))
        self.assertIn("6 个非 HTML 资源", message)
        self.assertIn("合计 5.0 MiB", message)
        self.assertIn("包括 game.js (1 B)", message)
        self.assertEqual(message.count(".js.map"), 4)
        self.assertIn("另有 1 个", message)

    def test_examples_fill_five_slots_and_deprioritize_minified_files(self) -> None:
        message = self.cache_warning(self.package({
            "index.html": page(),
            "vendor.min.js": b" " * (2 * 1024 * 1024),
            "intro.mp4": b"x" * (1024 * 1024),
            "app.mjs": "1",
            "hero.png": PNG,
            "data-20261228.json": "{}",
            "sound.ogg": b"abc",
        }))
        self.assertIn("6 个非 HTML 资源", message)
        self.assertIn("3.0 MiB", message)
        self.assertIn("另有 1 个", message)
        self.assertNotIn("vendor.min.js", message)
        names = ["intro.mp4", "app.mjs", "hero.png", "sound.ogg", "data-20261228.json"]
        positions = [message.index(name) for name in names]
        self.assertEqual(positions, sorted(positions))

    def test_zip_aliases_count_the_canonical_resource_once(self) -> None:
        archive = self.root / "toy.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("index.html", page())
            zf.writestr("game.js", " " * 4096)
            zf.writestr("./game.js", " " * 16384)
        message = self.cache_warning(archive)
        self.assertIn("1 个非 HTML 资源", message)
        self.assertEqual(message.count("game.js"), 1)
        self.assertIn("4.0 KiB", message)
        self.assertNotIn("16.0 KiB", message)

    def test_all_fingerprinted_assets_do_not_warn(self) -> None:
        self.assert_passes_without_findings(self.package({
            "index.html": page(),
            "help.HTM": page(),
            **{name: "x" for name in FINGERPRINTS["fingerprinted"]},
        }))


if __name__ == "__main__":
    unittest.main()
