"""Offline contract for the bot release workflow and manual preview."""
import json
import os
import pathlib
import shlex
import subprocess
import tempfile
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]


class ReleaseBotWorkflowTest(unittest.TestCase):
    def test_release_runs_only_on_main_and_uses_bot_for_changesets(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/changesets.yml').read_text())
        self.assertEqual(workflow[True], {'push': {'branches': ['main']}, 'workflow_dispatch': None})
        self.assertEqual(workflow['permissions'], {'contents': 'read'})
        self.assertEqual(workflow['concurrency']['group'], 'changesets-${{ github.ref }}')
        self.assertFalse(workflow['concurrency']['cancel-in-progress'])
        job = workflow['jobs']['release']
        self.assertEqual(job['if'], "github.ref == 'refs/heads/main'")
        steps = job['steps']
        checkout = next(step for step in steps if step.get('uses', '').startswith('actions/checkout@'))
        self.assertEqual(checkout['with']['fetch-depth'], 0)
        self.assertFalse(checkout['with']['persist-credentials'])
        recovery = next(step for step in steps if step.get('name') == 'Recover missing version tags')
        self.assertLess(steps.index(recovery), next(i for i, step in enumerate(steps) if step.get('uses', '').startswith('changesets/action@')))
        self.assertIn('python3 scripts/reconcile_release_tags.py', recovery['run'])
        self.assertEqual(recovery['env']['RELEASE_BOT_TOKEN'], '${{ secrets.RELEASE_BOT_TOKEN }}')
        action = next(step for step in steps if step.get('uses', '').startswith('changesets/action@'))
        self.assertEqual(action['if'], f"steps.{recovery['id']}.outputs.main-sha == github.sha")
        self.assertEqual(action['with']['github-token'], '${{ secrets.RELEASE_BOT_TOKEN }}')
        self.assertEqual(action['with']['version-script'], 'pnpm version-packages')
        self.assertNotIn('publish-script', action['with'])
        self.assertIs(action['with']['push-git-tags'], False)
        self.assertFalse(action['with']['create-github-releases'])

    def _release_fixture(self, private_package=False):
        workflow = yaml.safe_load((ROOT / '.github/workflows/changesets.yml').read_text())
        recovery = next(
            step for step in workflow['jobs']['release']['steps'] if step.get('name') == 'Recover missing version tags'
        )
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = pathlib.Path(tmp.name)
        remote = root / 'remote.git'
        repo = root / 'repo'
        repo.mkdir()

        def git(*args):
            return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

        git('init', '--bare', str(remote))
        git('init', '-b', 'main')
        git('config', 'user.name', 'Test')
        git('config', 'user.email', 'test@example.invalid')
        git('remote', 'add', 'origin', str(remote))
        if private_package:
            package = repo / 'packages/core/package.json'
            package.parent.mkdir(parents=True)
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.0.0', 'private': True}))
            git('add', '.')
        git('commit', '--allow-empty', '-m', 'baseline')
        baseline = git('rev-parse', 'HEAD')
        script = shlex.quote(str(ROOT / 'scripts/reconcile_release_tags.py'))
        run = recovery['run'].replace('python3 scripts/reconcile_release_tags.py', f'python3 {script} {baseline}')
        output = root / 'output'

        def recover(event_sha, ref='refs/heads/main'):
            git('checkout', '--detach', event_sha)
            output.write_text('')
            env = {**os.environ, 'GITHUB_REF': ref, 'GITHUB_OUTPUT': str(output), 'RELEASE_BOT_TOKEN': 'fixture'}
            subprocess.run(['bash', '-c', run], cwd=repo, env=env, check=True, capture_output=True)
            self.assertEqual(git('rev-parse', 'HEAD'), event_sha)
            lines = dict(line.split('=', 1) for line in output.read_text().splitlines())
            return lines.get('main-sha')

        return workflow, repo, git, recover

    def test_no_pending_changesets_after_rollback_leaves_baseline_untagged(self):
        workflow, repo, git, recover = self._release_fixture(private_package=True)
        package = repo / 'packages/core/package.json'
        package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.1.0', 'private': True}))
        git('commit', '-am', 'version bump')
        bumped = git('rev-parse', 'HEAD')
        git('revert', '--no-edit', 'HEAD')
        rollback = git('rev-parse', 'HEAD')
        git('push', 'origin', 'main')

        self.assertEqual(recover(rollback), rollback)
        # With no changesets, the eligible action must have no publish or tag step.
        steps = workflow['jobs']['release']['steps']
        action = next(step for step in steps if step.get('uses', '').startswith('changesets/action@'))
        self.assertNotIn('publish-script', action['with'])
        self.assertIs(action['with']['push-git-tags'], False)
        self.assertEqual(git('tag'), '@ctr/core@0.1.0')
        self.assertEqual(git('ls-remote', '--tags', '--refs', 'origin'), f'{bumped}\trefs/tags/@ctr/core@0.1.0')

    def test_stale_retry_preserves_the_pending_current_main_run(self):
        workflow, repo, git, recover = self._release_fixture()
        changesets = repo / '.changeset'
        changesets.mkdir()
        (changesets / 'first.md').write_text('first pending changeset')
        git('add', '.changeset')
        git('commit', '-m', 'first main push')
        first = git('rev-parse', 'HEAD')
        git('push', 'origin', 'main', 'main:refs/heads/mirror/refs/heads/main')
        self.assertEqual(recover(first), first)

        git('switch', 'main')
        (changesets / 'second.md').write_text('second pending changeset')
        git('add', '.changeset')
        git('commit', '-m', 'second main push')
        second = git('rev-parse', 'HEAD')
        git('push', 'origin', 'main')
        # The active run has already passed the version step. Model GitHub's
        # pending queue as the new push arrives, followed by a retry of that run.
        pending = [second]
        if workflow['concurrency'].get('queue') != 'max':
            pending.clear()
        pending.append(first)
        eligible = []
        for event_sha in pending:
            current_sha = recover(event_sha)
            self.assertEqual(current_sha, second)
            if current_sha == event_sha:
                eligible.append(event_sha)
        self.assertEqual(eligible, [second])
        self.assertIsNone(recover(second, 'refs/heads/Main'))

    def test_preview_stays_manual_and_read_only(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/release.yml').read_text())
        self.assertEqual(workflow[True], {'workflow_dispatch': None})
        self.assertEqual(workflow['permissions'], {'contents': 'read'})
        self.assertFalse(any('RELEASE_BOT_TOKEN' in str(step) for step in workflow['jobs']['preview']['steps']))

    def test_release_guide_uses_bot_and_links_to_manual_fallback(self):
        guide = (ROOT / '.changeset/README.md').read_text(encoding='utf-8')
        flow = guide.split('## Release flow\n', 1)[1].split('\n## ', 1)[0]
        flow = ' '.join(flow.split())
        self.assertIn('release bot to open or update', flow)
        self.assertIn('workflow tags the merged package versions', flow)
        self.assertIn('](../docs/releases.md#manual-fallback-and-tag-recovery)', flow)
        self.assertNotIn('`pnpm version-packages`', flow)
        self.assertNotIn('`pnpm release`', flow)

        releases = (ROOT / 'docs/releases.md').read_text(encoding='utf-8')
        fallback = releases.split('### Manual fallback and tag recovery\n', 1)[1].split('\n## ', 1)[0]
        fallback = ' '.join(fallback.split())
        self.assertIn('automation is unavailable and there is no open version pull request', fallback)
        self.assertIn('`changeset-release/main` branch in this repository from current `main`', fallback)
        self.assertIn('updates that branch and the same pull request', fallback)
        self.assertIn('`python3 scripts/reconcile_release_tags.py`', fallback)
        self.assertIn('manually run **Changesets** with `main` selected', ' '.join(releases.split()))


class ReleaseTagRecoveryTest(unittest.TestCase):
    def test_recovery_rejects_invalid_main_and_skips_repaired_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            remote = root / 'remote.git'
            repo = root / 'repo'
            repo.mkdir()

            def git(*args):
                return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

            git('init', '--bare', str(remote))
            git('init', '-b', 'main')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('remote', 'add', 'origin', str(remote))
            path = 'packages/core/package.json'
            package = repo / path
            package.parent.mkdir(parents=True)

            def commit_manifest(contents, message):
                package.write_bytes(contents)
                git('add', path)
                git('commit', '-m', message)
                return git('rev-parse', 'HEAD')

            def version(value):
                return commit_manifest(json.dumps({'name': '@ctr/core', 'version': value}).encode(), value)

            baseline = version('0.0.0')
            malformed = commit_manifest(b'{', 'malformed JSON')
            bad_encoding = commit_manifest(b'\xff', 'invalid encoding')
            non_object = commit_manifest(b'[]', 'manifest is not an object')
            missing_version = commit_manifest(b'{"name": "@ctr/core"}', 'missing version')
            invalid_tag = commit_manifest(b'{"name": "@ctr/bad name", "version": "0.0.0"}', 'invalid tag')
            version('0.0.0')
            first = version('0.1.0')
            command = ['python3', str(ROOT / 'scripts/reconcile_release_tags.py'), baseline]
            invalid_manifests = [('non-string version', b'{"name": "@ctr/core", "version": 1}')]
            for constant in ('NaN', 'Infinity', '-Infinity'):
                invalid_manifests.append((
                    f'JSON {constant}',
                    (f'{{"name": "@ctr/core", "version": "0.1.1", "extra": [{constant}]}}').encode(),
                ))
            for value in ('not-semver', 'v1.0.0', '1.0', '01.0.0', '1.0.0-01', '1.0.0-a..b', '1.0.0+', '١.0.0'):
                invalid_manifests.append((value, json.dumps({'name': '@ctr/core', 'version': value}).encode()))
            invalid_manifests.append(('leading dash', b'{"name": "-broken", "version": "0.1.1"}'))
            # core@ plus the prerelease fills 250 bytes before Git adds .lock.
            longest = '1.0.0-rc.' + 'a' * 236
            for label, name, value in (
                ('oversized lock', '@ctr/core', longest + 'a'),
                ('oversized scope', '@' + 'é' * 128 + '/core', '0.1.1'),
                ('multibyte lock', '@ctr/coré', longest),
            ):
                invalid_manifests.append((label, json.dumps({'name': name, 'version': value}).encode()))
            invalid_history = [malformed, bad_encoding, non_object, missing_version, invalid_tag]
            for label, contents in invalid_manifests:
                invalid_history.append(commit_manifest(contents, label))
                git('commit', '--allow-empty', '-m', 'unrelated main change')
                invalid_tip = git('rev-parse', 'HEAD')
                git('push', 'origin', 'main')
                with self.subTest(main=label):
                    result = subprocess.run(command, cwd=repo, check=False, capture_output=True, text=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(f'Invalid package manifest at {invalid_tip}:{path}', result.stderr)
                    self.assertEqual(git('tag'), '')
                    self.assertEqual(git('ls-remote', '--tags', 'origin'), '')

            version('0.1.0')
            second = version('0.1.1')
            prerelease = '1.0.0-rc.1.x01+build.007'
            third = version(prerelease)
            boundary = version(longest)
            stable = version('1.0.1')
            git('push', 'origin', 'main')
            with self.subTest(main='repaired'):
                result = subprocess.run(command, cwd=repo, check=False, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    git('ls-remote', '--tags', '--refs', 'origin').splitlines(),
                    [
                        f'{first}\trefs/tags/@ctr/core@0.1.0',
                        f'{second}\trefs/tags/@ctr/core@0.1.1',
                        f'{third}\trefs/tags/@ctr/core@{prerelease}',
                        f'{boundary}\trefs/tags/@ctr/core@{longest}',
                        f'{stable}\trefs/tags/@ctr/core@1.0.1',
                    ],
                )
                for commit in invalid_history:
                    self.assertIn(f'Warning: Invalid package manifest at {commit}:{path}', result.stderr)

    def test_recovery_tracks_versions_across_package_moves(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            remote = root / 'remote.git'
            repo = root / 'repo'
            repo.mkdir()

            def git(*args):
                return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

            git('init', '--bare', str(remote))
            git('init', '-b', 'main')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('remote', 'add', 'origin', str(remote))
            package = repo / 'packages/core/package.json'
            package.parent.mkdir(parents=True)
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.0.0'}), encoding='utf-8')
            git('add', '.')
            git('commit', '-m', 'baseline')
            baseline = git('rev-parse', 'HEAD')

            git('mv', 'packages/core', 'packages/core-moved')
            git('commit', '-m', 'move without a version bump')
            (repo / 'apps').mkdir()
            git('mv', 'packages/core-moved', 'apps/core')
            package = repo / 'apps/core/package.json'
            package.write_text('{', encoding='utf-8')
            git('add', '.')
            git('commit', '-m', 'move with a malformed manifest')
            malformed = git('rev-parse', 'HEAD')
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.0.0'}), encoding='utf-8')
            git('commit', '-am', 'repair the manifest without a version bump')

            git('mv', 'apps/core', 'packages/core')
            package = repo / 'packages/core/package.json'
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.1.0'}), encoding='utf-8')
            git('add', '.')
            git('commit', '-m', 'move and bump the version')
            bumped = git('rev-parse', 'HEAD')

            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.0.0'}), encoding='utf-8')
            git('commit', '-am', 'restore the baseline version')
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.1.0'}), encoding='utf-8')
            git('commit', '-am', 'bring back the bumped version')
            git('push', 'origin', 'main')

            command = ['python3', str(ROOT / 'scripts/reconcile_release_tags.py'), baseline]
            result = subprocess.run(command, cwd=repo, check=False, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(f'Warning: Invalid package manifest at {malformed}:apps/core/package.json', result.stderr)
            self.assertEqual(git('ls-remote', '--tags', '--refs', 'origin'), f'{bumped}\trefs/tags/@ctr/core@0.1.0')

    def test_recovers_each_main_version_with_pending_changesets(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            remote = root / 'remote.git'
            repo = root / 'repo'
            subprocess.run(['git', 'init', '--bare', str(remote)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(['git', 'init', str(repo)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            def git(*args):
                return subprocess.run(['git', *args], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()

            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('remote', 'add', 'origin', str(remote))
            package = repo / 'packages/core/package.json'
            package.parent.mkdir(parents=True)

            def version(value):
                package.write_text(json.dumps({'name': '@ctr/core', 'version': value}))
                git('add', '.')
                git('commit', '-m', value)
                return git('rev-parse', 'HEAD')

            baseline = version('0.0.0')
            main_branch = git('branch', '--show-current')
            git('checkout', '-b', 'version-pr')
            version('0.1.0')
            git('checkout', main_branch)
            git('merge', '--no-ff', 'version-pr', '-m', 'merge version PR')
            first = git('rev-parse', 'HEAD')
            git('tag', '@ctr/other@1.0.0', baseline)
            second = version('0.1.1')
            (repo / '.changeset').mkdir()
            (repo / '.changeset/pending.md').write_text('pending')
            git('add', '.')
            git('commit', '-m', 'pending changeset')
            git('push', 'origin', 'HEAD:refs/heads/main')
            unrelated = 'release\u2028notes'
            git('tag', unrelated, baseline)
            git('push', 'origin', f'refs/tags/{unrelated}')
            git('tag', '-a', 'local-review-note', '-m', 'local review note', first)
            git('config', 'push.followTags', 'true')
            script = ROOT / 'scripts/reconcile_release_tags.py'
            subprocess.run(['python3', str(script), baseline], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            # A previous push may have failed after creating local tags.
            git('push', '--no-follow-tags', 'origin', ':refs/tags/@ctr/core@0.1.0')
            subprocess.run(['python3', str(script), baseline], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.assertEqual(git('ls-remote', '--tags', 'origin', f'refs/tags/{unrelated}'),
                             f'{baseline}\trefs/tags/{unrelated}')
            self.assertEqual(git('rev-parse', '@ctr/core@0.1.0'), first)
            self.assertEqual(git('rev-parse', '@ctr/core@0.1.1'), second)
            self.assertEqual(git('ls-remote', '--tags', 'origin', 'refs/tags/@ctr/core@0.1.0').split()[0], first)
            self.assertEqual(git('ls-remote', '--tags', 'origin', 'refs/tags/@ctr/core@0.1.1').split()[0], second)
            self.assertNotIn('@ctr/core@0.0.0', git('tag').splitlines())
            self.assertEqual(git('rev-parse', '@ctr/other@1.0.0'), baseline)
            self.assertEqual(git('cat-file', '-t', 'refs/tags/local-review-note'), 'tag')
            self.assertEqual(git('ls-remote', '--tags', 'origin', 'refs/tags/local-review-note'), '')

    def test_recovery_fetches_squash_merge_while_version_branch_is_checked_out(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            remote = root / 'remote.git'
            repo = root / 'repo'
            subprocess.run(['git', 'init', '--bare', str(remote)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(['git', 'init', '-b', 'main', str(repo)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            def git(*args):
                return subprocess.run(['git', *args], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()

            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('remote', 'add', 'origin', str(remote))
            package = repo / 'packages/core/package.json'
            package.parent.mkdir(parents=True)
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.0.0'}))
            git('add', '.')
            git('commit', '-m', 'baseline')
            baseline = git('rev-parse', 'HEAD')
            git('push', 'origin', 'main')
            git('checkout', '-b', 'version-pr')
            package.write_text(json.dumps({'name': '@ctr/core', 'version': '0.1.0'}))
            git('commit', '-am', 'version bump')
            branch_commit = git('rev-parse', 'HEAD')
            git('checkout', 'main')
            git('merge', '--squash', 'version-pr')
            git('commit', '-m', 'squash version PR')
            merged = git('rev-parse', 'HEAD')
            self.assertNotEqual(branch_commit, merged)
            git('push', 'origin', 'main')
            # Simulate an out-of-date remote-tracking ref when recovery starts.
            git('update-ref', 'refs/remotes/origin/main', baseline)
            git('checkout', 'version-pr')
            script = ROOT / 'scripts/reconcile_release_tags.py'
            subprocess.run(['python3', str(script), baseline], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.assertEqual(git('rev-parse', 'HEAD'), branch_commit)
            self.assertEqual(git('ls-remote', '--tags', 'origin', 'refs/tags/@ctr/core@0.1.0').split()[0], merged)


if __name__ == '__main__':
    unittest.main()
