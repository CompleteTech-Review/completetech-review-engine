#!/usr/bin/env python3
"""Exercise the lifecycle check against disposable copies of the real module."""

import importlib.util
import pathlib
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
checker = pathlib.Path(__file__).with_name("check_lifecycle.py")
source = pathlib.Path(sys.argv[1]).read_text()


def run(contents, expected, label):
    with tempfile.TemporaryDirectory() as directory:
        path = pathlib.Path(directory) / "main.tf"
        path.write_text(contents)
        result = subprocess.run([sys.executable, str(checker), str(path)], capture_output=True, text=True)
        if (result.returncode == 0) != expected:
            raise SystemExit(f"{label}: unexpected result: {result.stderr}")
    print(f"{label}: passed")


run(source, True, "original")
for name in ("source", "dlq"):
    marker = f'resource "aws_sqs_queue" "{name}"'
    start = source.index(marker)
    guard = source.index("prevent_destroy = true", start)
    for replacement, label in (("# prevent_destroy = true", "commented"), ("", "removed"), ("prevent_destroy = false", "false")):
        changed = source[:guard] + source[guard:].replace("prevent_destroy = true", replacement, 1)
        run(changed, False, f"{name} {label}")

dlq_start = source.index('resource "aws_sqs_queue" "dlq"')
drive_start = source.index('resource "aws_sqs_queue_redrive_allow_policy"', dlq_start)
dlq = source[dlq_start:drive_start]
dlq_without_guard = dlq.replace("prevent_destroy = true", "", 1)
dlq_lifecycle = "  lifecycle {\n    prevent_destroy = true\n  }"
assert dlq.count(dlq_lifecycle) == 1
block_commented = "/*\n" + dlq_lifecycle + "\n*/"
slash_commented = "\n".join("//" + line for line in dlq_lifecycle.splitlines())
run(source[:dlq_start] + dlq.replace(dlq_lifecycle, block_commented, 1) + source[drive_start:], False, "multiline block lifecycle")
run(source[:dlq_start] + dlq.replace(dlq_lifecycle, slash_commented, 1) + source[drive_start:], False, "multiline slash lifecycle")
run(source.replace('resource "aws_sqs_queue" "dlq"', 'resource "aws_sqs_queue" "renamed"', 1), False, "renamed dlq")
run(source[:dlq_start] + dlq.replace("prevent_destroy = true", "prevent_destroy = true && false", 1) + source[drive_start:], False, "trailing expression")
run(source[:dlq_start] + dlq.replace("  lifecycle {", "  dynamic lifecycle {", 1) + source[drive_start:], False, "dynamic lifecycle header")
run(source[:dlq_start] + dlq.replace(dlq_lifecycle, "  lifecycle {\n    precondition {\n      prevent_destroy = true\n    }\n  }", 1) + source[drive_start:], False, "nested guard")

# A tokenizer assertion pins comment removal itself: // punctuation left in the
# stream could otherwise make the placement check reject for an unrelated reason.
spec = importlib.util.spec_from_file_location("lifecycle_checker", checker)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
for comment, label in ((block_commented, "block tokens"), (slash_commented, "slash tokens")):
    if any(token not in ("\n",) for token in module.tokens(comment)):
        raise SystemExit(f"{label}: comment content reached the token stream")
    print(f"{label}: passed")
run(source[:dlq_start] + dlq.replace("  lifecycle {\n    prevent_destroy = true\n  }", "  # lifecycle { prevent_destroy = true }", 1) + source[drive_start:], False, "commented lifecycle")
run(source[:dlq_start] + dlq.replace("prevent_destroy = true", "// prevent_destroy = true", 1) + source[drive_start:], False, "slash comment")
run(source[:dlq_start] + dlq.replace("prevent_destroy = true", "/* prevent_destroy = true */", 1) + source[drive_start:], False, "block comment")
run(source[:dlq_start] + dlq_without_guard + '# lifecycle { prevent_destroy = true }\n' + source[drive_start:], False, "outside comment")
run(source[:dlq_start] + dlq_without_guard + '/* lifecycle { prevent_destroy = true } */\n' + source[drive_start:], False, "outside block comment")
source_guard = "    prevent_destroy = true\n    precondition {"
assert source.count(source_guard) == 1
reordered = source.replace(source_guard, "    precondition {", 1).replace(
    '      error_message = "Declared region and partition must match the AWS provider."\n    }',
    '      error_message = "Declared region and partition must match the AWS provider."\n    }\n    prevent_destroy = true',
    1,
)
run(reordered, True, "guard after precondition")
run(source.replace('  lifecycle {\n    prevent_destroy = true', '  # braces { and comment //\n  lifecycle {\n    prevent_destroy = true', 1), True, "comment syntax")
run(source.replace('  lifecycle {\n    prevent_destroy = true', '  lifecycle {\n    note = "# // /* } \\\" still string"\n    prevent_destroy = true', 1), True, "string syntax")
