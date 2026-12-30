# Synthetic inline suggestion application and budget evidence

This offline acceptance test exercises `runMockReview` and the consolidated review composer with a synthetic TypeScript pull request, a pinned head SHA, a matching Git blob SHA, and a hand-authored modified-file diff. Its context lines shift the diff around the edited lines, so emitted positions and replacement application use the reviewed file's actual coordinates.

The case supplies five equally eligible findings with a four-comment budget. It serializes the composed payload, checks that review and check outputs bind to the pinned head, verifies the inline and summary-only accounting, and extracts suggestion fences from the serialized comments. One selected candidate has an incorrect expected line and is emitted as a plain finding comment without a patch. A valid candidate after the budget is accounted for as summary-only and is not published inline.

The test independently applies extracted replacements in descending start-line order and compares the complete resulting TypeScript file with a literal expected file. The replacements are nonoverlapping; the assertion covers the unchanged context and shifted lines as well as each edited line. This establishes deterministic synthetic application and budget evidence for the current composer contract.

This does not establish suggestion precision or cost on the platform's own pull requests, nor does it close the M1 live baseline or other tracker prerequisites. Those require separately collected and reviewed platform PR evidence.
