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


if __name__ == "__main__":
    unittest.main()
