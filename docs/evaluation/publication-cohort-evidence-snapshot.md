# Publication cohort evidence snapshots

`scoreFeedbackPrecisionPublicationCohorts` takes one bounded snapshot of its
caller supplied findings, signals, run metadata, publication observations and
boundaries before validating or scoring them. This keeps finding identity,
model provenance and signal attribution identical at every publication
boundary. Inputs must be arrays of plain data objects; accessors, sparse arrays,
cycles and exotic object prototypes are rejected with `unsupported_input`.

The snapshot does not change publication eligibility, inclusive timestamp
comparison at full fractional-second precision, signal deduplication or the
existing work limits. All findings, signals and metadata are still validated
before publication exclusions are applied. The helper remains an offline
calculation over trusted caller supplied publication observations.
