"""Offline contract for the bot release workflow and manual preview."""
import pathlib
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]


class ReleaseBotWorkflowTest(unittest.TestCase):
    def test_release_runs_only_on_main_and_uses_bot_for_changesets(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/changesets.yml').read_text())
        self.assertEqual(workflow[True], {'push': {'branches': ['main']}})
        self.assertEqual(workflow['permissions'], {'contents': 'read'})
        self.assertFalse(workflow['concurrency']['cancel-in-progress'])
        steps = workflow['jobs']['release']['steps']
        checkout = next(step for step in steps if step.get('uses', '').startswith('actions/checkout@'))
        self.assertEqual(checkout['with']['fetch-depth'], 0)
        self.assertFalse(checkout['with']['persist-credentials'])
        action = next(step for step in steps if step.get('uses', '').startswith('changesets/action@'))
        self.assertEqual(action['with']['github-token'], '${{ secrets.RELEASE_BOT_TOKEN }}')
        self.assertEqual(action['with']['version-script'], 'pnpm version-packages')
        self.assertEqual(action['with']['publish-script'], 'pnpm release')
        self.assertTrue(action['with']['push-git-tags'])
        self.assertFalse(action['with']['create-github-releases'])

    def test_preview_stays_manual_and_read_only(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/release.yml').read_text())
        self.assertEqual(workflow[True], {'workflow_dispatch': None})
        self.assertEqual(workflow['permissions'], {'contents': 'read'})
        self.assertFalse(any('RELEASE_BOT_TOKEN' in str(step) for step in workflow['jobs']['preview']['steps']))


if __name__ == '__main__':
    unittest.main()
