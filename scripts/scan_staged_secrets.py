#!/usr/bin/env python3
"""Scan added and changed index blobs without exposing their contents."""
import json
import re
import subprocess
import sys

KEYS = (
    'GITHUB_PRIVATE_KEY', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_WEBHOOK_SECRET_PREVIOUS',
    'GITHUB_PLANNER_WEBHOOK_SECRET', 'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS',
    'STRIPE_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET_PREVIOUS',
    'PAYMENT_EVENTS_DATABASE_URL', 'DATABASE_URL', 'AUTHORIZATION_TENANT_DATABASE_URL',
    'AUTHORIZATION_SECURITY_DATABASE_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
)
ASSIGNMENT = re.compile(
    rb'(?m)^[ \t]*(?:export[ \t]+)?["\']?(?:' + b'|'.join(k.encode() for k in KEYS)
    + rb')["\']?[ \t]*([:=])[ \t]*([^\r\n]*)', re.IGNORECASE)
PRIVATE_KEY = re.compile(rb'-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----')
SHELL_REFERENCE = re.compile(
    rb'^(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*)$')
SECRET_ARN = re.compile(
    rb'arn:aws(?:-us-gov|-cn)?:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]+')


def git(*args):
    result = subprocess.run(['git', '--no-replace-objects', *args],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise RuntimeError('git input unavailable')
    return result.stdout


def has_literal_assignment(blob):
    for match in ASSIGNMENT.finditer(blob):
        value = match.group(2).strip()
        if match.group(1) == b':' and re.fullmatch(
                rb'''(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')[ \t]*,''', value):
            value = value[:-1].rstrip()
        single_quoted = value.startswith(b"'")
        if len(value) >= 2 and value[:1] in (b'"', b"'") and value[-1:] == value[:1]:
            value = value[1:-1]
        if not value or SECRET_ARN.fullmatch(value):
            continue
        if not single_quoted and SHELL_REFERENCE.fullmatch(value):
            continue
        return True
    return False


def rules(blob):
    found = set()
    if PRIVATE_KEY.search(blob):
        found.add('private-key')
    # Node's process.loadEnvFile removes carriage returns before parsing.
    if has_literal_assignment(blob) or (
            b'\r' in blob and has_literal_assignment(blob.replace(b'\r', b''))):
        found.add('credential-assignment')
    return found


def main():
    try:
        if git('ls-files', '--unmerged', '-z'):
            raise RuntimeError('unmerged index')
        raw = git('diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', '--ignore-submodules=none',
                  '--diff-filter=ACMRT')
        records = raw.split(b'\0')
        if records[-1] != b'' or len(records) % 2 != 1:
            raise RuntimeError('invalid index listing')
        findings = []
        for metadata, path in zip(records[0:-1:2], records[1:-1:2]):
            fields = metadata.split()
            if len(fields) != 5 or fields[1] not in (b'100644', b'100755', b'120000'):
                raise RuntimeError('unsupported staged entry')
            oid = fields[3].decode('ascii')
            if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', oid):
                raise RuntimeError('invalid object id')
            blob = git('cat-file', 'blob', oid)
            safe_path = json.dumps(path.decode('utf-8', 'surrogateescape'), ensure_ascii=True)
            for rule in sorted(rules(blob)):
                findings.append((safe_path, rule))
        for path, rule in findings:
            print(f'{path}: {rule}', file=sys.stderr)
        return 1 if findings else 0
    except (OSError, RuntimeError, UnicodeError):
        print('secret scan error: unable to read staged input', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
