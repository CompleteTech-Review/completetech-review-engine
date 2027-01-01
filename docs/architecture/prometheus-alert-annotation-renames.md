# Prometheus alert annotation rename evidence

`comparePrometheusAlertAnnotationRenames` compares caller-normalized `before`
and `after` inventories. A rule is identified by `(ruleset, group, alert)`;
its explicit annotation keys and source location are supplied by the caller.
Each template binding includes a receiver, that same rule identity, and the
supplied template reference. A finding requires the same binding on both sides,
a key declared by the previous rule, and a required direct key read that is no
longer declared by the revised rule. Optional guarded reads are not reported.

This is bounded offline evidence (10,000 rules and templates, and 10,000 total
reads or annotation keys per inventory). Incomplete inventories produce no
findings. Results include the previous and current rule locations and the
template reference without storing template text. The module does not parse
Prometheus rules or templates, prove the inventory is authentic, interpret
template control flow, send notifications, or predict actual delivery. Multiple
declarations for a rule identity are treated as a combined annotation set and
the lexically first source location is reported; callers should provide a
normalized, authoritative inventory.

Rollback is to remove this internal helper, its focused test, this note, and its
changeset. It has no public export or runtime registration, so rollback does not
require configuration or data migration.
