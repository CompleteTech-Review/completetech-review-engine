# SQLFluff file coverage comparison

`compareSqlfluffFileCoverage` compares two already-decoded reports using the
existing SQLFluff `3.4.2` projector. Each revision must provide the complete
reviewed SQL file inventory and exactly one successful or failed report per file;
the projector rejects missing reports, duplicate reports, unreviewed paths and a
mismatched tool version before comparison.

The caller supplies one-to-one file correspondence, including any rename identity.
Corresponded successful files are comparable and report added and removed rule
violations by rule code and one-based line and position. If a violation set is
unchanged, coverage is stable. A successful-to-failed transition identifies a new
parsing or templating failure; failed-to-successful is recovery; transitions
between failure causes and persistent failures remain explicit and have no rule
delta. A file is never represented as clean when either report failed.

Files without caller-confirmed correspondence are returned as unpaired, with their
success or failure status preserved. This includes additions and removals and does
not infer identity from matching names or contents. Results contain only paths,
failure kinds, rule codes and coordinates; SQL, descriptions and fix bodies are
excluded. All evidence retains the `static_tool` ceiling.

This is an offline comparison of caller-decoded synthetic or authenticated reports.
It does not run SQLFluff, establish report provenance, infer rename correspondence,
or establish database or migration runtime safety. A caller must bind both reports
and correspondence to their authorized revisions.
