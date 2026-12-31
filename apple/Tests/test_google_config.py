"""TEST. Disposable project copy only. No provider console, credentials or sign-in."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
FAKE = '1234567890-dayfoldtestonly.apps.googleusercontent.com'


class Configuration(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/'project.yml'
        self.tool = self.path.with_name('configure_google.py')
        shutil.copyfile(ROOT/self.tool.name, self.tool)
        target = """    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: org.dayfold.mail
    info:
      properties:
        CFBundleURLTypes:
          - CFBundleURLName: org.dayfold.mail.setup
            CFBundleTypeRole: Viewer
            CFBundleURLSchemes: [dayfold]
"""
        self.original = 'targets:\n  Dayfold-iOS:\n' + target + '  Dayfold-macOS:\n' + target
        self.path.write_text(self.original)

    def invoke(self, identifier=FAKE, check=False, ok=True):
        before = self.path.read_text()
        args = [sys.executable, '-IB', self.tool] + (['--check'] if check else [])
        run = subprocess.run(args, capture_output=True, text=True, input=identifier + '\n', timeout=10)
        self.assertEqual(run.returncode == 0, ok)
        if not ok or check:
            self.assertEqual(self.path.read_text(), before)
        self.assertNotIn(FAKE, run.stdout + run.stderr)

    def test_both_targets(self):
        self.invoke(check=True, ok=False)
        self.invoke()
        after = self.path.read_text()
        self.assertEqual(after.count('GIDClientID: "' + FAKE + '"'), 2)
        self.assertEqual(after.count('com.googleusercontent.apps.1234567890-dayfoldtestonly'), 2)
        self.assertEqual(after.count('CFBundleURLSchemes: [dayfold]'), 2)
        self.invoke(check=True)
        self.invoke()
        self.assertEqual(self.path.read_text(), after)
        self.invoke(FAKE.replace('testonly', 'rotated'), ok=False)
        self.path.write_text(after.replace('GIDClientID:', 'Other:', 1))
        self.invoke(ok=False)

    def test_unexpected_inputs(self):
        for identifier in [FAKE + '\nmore', '{"client":"TEST"}', 'not-an-id', '', FAKE + '/foo', '5'*129+FAKE]:
            self.invoke(identifier, ok=False)
        self.path.write_text(self.original.replace('[dayfold]', '[other]', 1))
        self.invoke(ok=False)

    def test_matching_fork_bundle_ids(self):
        prefix = 'PRODUCT_BUNDLE_IDENTIFIER: '
        fork = self.original.replace(prefix+'org.dayfold.mail', prefix+'example.mail.test', 1)
        self.path.write_text(fork)
        self.invoke(ok=False)
        self.path.write_text(fork.replace(prefix+'org.dayfold.mail', prefix+'example.mail.test'))
        self.invoke()
        self.invoke(check=True)

    def test_leave_git_project_unconfigured(self):
        # Covers .git files in linked worktrees and directories in normal checkouts.
        git = self.path.parent/'.git'
        git.write_text('gitdir: TEST')
        self.invoke(ok=False)
        git.unlink()
        git.mkdir()
        self.invoke(ok=False)
        self.assertEqual(self.path.read_text(), self.original)


if __name__ == '__main__':
    unittest.main()
