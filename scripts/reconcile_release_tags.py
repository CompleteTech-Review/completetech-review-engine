"""Recover package version tags missed by the main-branch release workflow."""

import json
import os
import re
import subprocess
import sys

# Last main commit before the automated release workflow was introduced.
BASELINE = '4dd72dcba8804ae80ed3f82b7a9a28342a49571e'
PACKAGE = re.compile(r'^(?:apps|packages)/[^/]+/package\.json$')
SEMVER_NUMBER = r'(?:0|[1-9][0-9]*)'
SEMVER_PRERELEASE_ID = rf'(?:{SEMVER_NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
SEMVER = re.compile(
    rf'{SEMVER_NUMBER}\.{SEMVER_NUMBER}\.{SEMVER_NUMBER}'
    rf'(?:-{SEMVER_PRERELEASE_ID}(?:\.{SEMVER_PRERELEASE_ID})*)?'
    r'(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?'
)


def git(*args, check=True):
    return subprocess.run(['git', *args], check=check, stdout=subprocess.PIPE).stdout


def reject_json_constant(value: str) -> None:
    raise ValueError(f'invalid JSON constant: {value}')


def manifest(commit, path):
    entry = git('--literal-pathspecs', 'ls-tree', '-z', commit, '--', path)
    if not entry:
        return None
    mode, _, oid = entry.split(b'\t', 1)[0].split()
    try:
        if mode not in (b'100644', b'100755'):
            raise ValueError('expected a regular file')
        contents = git('cat-file', 'blob', oid.decode()).decode('utf-8-sig')
        data = json.loads(contents, parse_constant=reject_json_constant)
        if not isinstance(data, dict):
            raise TypeError('expected a JSON object')
        name, version = data.get('name'), data.get('version')
        if not isinstance(name, str) or not name:
            raise ValueError('expected a nonempty string name')
        if name.startswith('-'):
            raise ValueError('Git tag names cannot start with a dash')
        if not isinstance(version, str) or not SEMVER.fullmatch(version):
            raise ValueError('expected a SemVer version string')
        ref = f'refs/tags/{name}@{version}'
        # Git locks the loose ref before writing it. The Ubuntu runner allows
        # 255 bytes per filename, including the suffix on the last component.
        if any(len(part) > 255 for part in os.fsencode(ref + '.lock').split(b'/')):
            raise ValueError('tag lock path component exceeds 255 bytes')
        if subprocess.run(['git', 'check-ref-format', ref], check=False).returncode:
            raise ValueError('name and version do not form a valid tag')
    except (TypeError, ValueError, RecursionError, subprocess.CalledProcessError) as error:
        raise ValueError(f'Invalid package manifest at {commit}:{path}: {error}') from error
    return name, version


def historical_manifest(commit, path):
    try:
        return manifest(commit, path)
    except ValueError as error:
        print(f'Warning: {error}', file=sys.stderr)
        return None


def package_paths(commit):
    paths = git('ls-tree', '-rt', '--name-only', '-z', commit, '--', 'apps', 'packages')
    return filter(PACKAGE.fullmatch, paths.decode(errors='surrogateescape').split('\0'))


def reconcile(baseline):
    baseline = git('rev-parse', '--verify', f'{baseline}^{{commit}}').decode().strip()
    git('fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main')
    history = git('rev-list', '--first-parent', 'refs/remotes/origin/main').decode().splitlines()
    if baseline not in history:
        raise RuntimeError('Release baseline is not in the first-parent history')

    # Validate the fetched main tip before creating any tags, including manifests
    # carried forward unchanged from an earlier commit.
    tip = history[0]
    current = {path: manifest(tip, path) for path in package_paths(tip)}
    # A package version remains known even if its manifest moves or disappears.
    seen_versions = set()
    for path in package_paths(baseline):
        package = historical_manifest(baseline, path)
        if package is not None:
            seen_versions.add(package)
    # Git separates records with LF and fields with TAB. Other whitespace can be part of a ref.
    remote_tags = {
        line.split(b'\t', 1)[1]
        for line in git('ls-remote', '--tags', '--refs', 'origin').split(b'\n')
        if line
    }
    pending = []
    for commit in reversed(history[:history.index(baseline)]):
        parent = git('rev-parse', f'{commit}^').decode().strip()
        paths = git('diff', '--name-only', '-z', '--no-renames', parent, commit)
        versions = set()
        for path in filter(PACKAGE.fullmatch, paths.decode(errors='surrogateescape').split('\0')):
            package = current.get(path) if commit == tip else historical_manifest(commit, path)
            if package is not None:
                versions.add(package)
        for name, version in sorted(versions - seen_versions):
            tag = f'{name}@{version}'
            ref = f'refs/tags/{tag}'
            if os.fsencode(ref) in remote_tags:
                continue
            if subprocess.run(['git', 'show-ref', '--verify', '--quiet', ref]).returncode == 0:
                if git('rev-parse', f'{ref}^{{commit}}').decode().strip() != commit:
                    raise RuntimeError(f'Local tag {tag} points to a different commit')
            else:
                git('tag', tag, commit)
                print(f'Created {tag} at {commit}', flush=True)
            pending.append(ref)
        seen_versions.update(versions)
    if pending:
        git('push', '--no-follow-tags', 'origin', *pending)


if __name__ == '__main__':
    try:
        reconcile(sys.argv[1] if len(sys.argv) > 1 else BASELINE)
    except ValueError as error:
        sys.exit(str(error))
