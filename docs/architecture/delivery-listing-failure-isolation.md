# Delivery listing failure isolation

Each app's delivery listing is checked and copied in full before any observation
from that app is submitted to the sink. The worker validates the completeness
flag, array density, and each row using the same ID, timestamp, status code and
redelivery constraints as the GitHub client. An invalid envelope, nonboolean
completeness flag, sparse array, malformed row, throwing property access or
reader rejection marks only that app's observation as failed. No rows from a
failed listing are recorded or considered for redrive, and the other app still
runs.

Valid truncated listings remain useful partial observations: all their rows are
recorded and processed, while the app contributes one unavailable work item for
truncation. Sink failures continue to count once per failed write. The scheduled
five-minute run continues after malformed listings, and a later tick can recover
normally. Transport and retry policy are unchanged.

The focused local doubles verify both reader forms and the scheduled path. They
do not exercise live GitHub access or production delivery persistence.
