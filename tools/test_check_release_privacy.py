import hashlib
import io
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile

if __package__:
    from . import check_release_privacy as privacy
else:
    import check_release_privacy as privacy


class ReleasePrivacyTest(unittest.TestCase):
    def test_private_content_is_reported_without_the_value(self):
        samples = [
            b"ghp_" + b"A" * 24,
            b"-----BEGIN " + b"PRIVATE KEY-----\n" + b"A" * 32,
            b"/home/example/test",
            b"/Users/example/test",
            rb"C:\Users\example\test",
            b"//# sourceMappingURL=data:application/json;base64,AAAA",
        ]
        for index, sample in enumerate(samples):
            with self.subTest(index=index), self.assertRaises(privacy.AuditError) as failure:
                privacy.inspect_content(b"\0" + sample + b"\0")
            self.assertNotIn(sample.decode(), str(failure.exception))
            self.assertNotIn("example", str(failure.exception))

    def test_external_map_reference_is_not_an_inline_map(self):
        privacy.inspect_content(b"//# sourceMappingURL=leaflet.js.map")

    def test_normal_inventory_and_digest(self):
        files = privacy.check_members([
            ("./", "directory", 0, None),
            ("./bin/", "directory", 0, None),
            ("./bin/app", "file", 2, lambda: b"ok"),
        ], {"bin/app"})
        self.assertEqual(files, {"bin/app": hashlib.sha256(b"ok").hexdigest()})

    def test_reject_unexpected_files_before_reading_them(self):
        for name in ["code.rs", "ui.js.map", "debug.pdb", ".env", "../app", "/app", "app/"]:
            with self.subTest(name=name), self.assertRaises(privacy.AuditError):
                privacy.check_members([(name, "file", 1, self.fail)], {"app"})

    def test_incomplete_or_ambiguous_archive(self):
        valid = ("app", "file", 1, lambda: b"x")
        for entries in [
            [], [valid, ("./app", "file", 1, self.fail)], [("app", "special", 0, self.fail)],
            [("app", "file", 2, lambda: b"x")], [("app", "file", 2**30, self.fail)],
        ]:
            with self.assertRaises(privacy.AuditError):
                privacy.check_members(entries, {"app"})

    def test_apk_link(self):
        archive = io.BytesIO()
        link = zipfile.ZipInfo("app")
        link.external_attr = stat.S_IFLNK << 16
        with zipfile.ZipFile(archive, "w") as bundle:
            bundle.writestr(link, "target")
        with zipfile.ZipFile(archive) as bundle, self.assertRaises(privacy.AuditError):
            privacy.check_members(privacy.apk_entries(bundle), {"app"})

    def test_manifest_is_complete_unique_and_matches_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "app").write_bytes(b"ok")
            digest = hashlib.sha256(b"ok").hexdigest()
            manifest = root / "sums"
            line = f"{digest}  app\n"
            manifest.write_text(line)
            privacy.verify_checksums(root, "sums", {"app"})
            for bad in ["", line * 2, line.replace("app", "../app"), "0" * 64 + "  app\n"]:
                manifest.write_text(bad)
                with self.assertRaises(privacy.AuditError):
                    privacy.verify_checksums(root, "sums", {"app"})

    def test_unlisted_file_in_release_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "debug.pdb").touch()
            with self.assertRaises(privacy.AuditError):
                privacy.audit(root)
