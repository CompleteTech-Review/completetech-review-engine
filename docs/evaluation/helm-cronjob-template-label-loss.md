# Helm CronJob generated Job label loss

`compareHelmCronJobTemplateLabelLoss` compares caller-normalized CronJob metadata,
Job template metadata, and Pod template labels across two renders. The caller supplies
explicit, nonempty `matchLabels` equality requirements keyed by CronJob name and
namespace. A result is emitted only when the complete before render's Job template
satisfied every required key/value and the retained CronJob's after Job template is
missing or changed for one or more required keys that remain on the CronJob or Pod
template. The result lists lost keys and source template/document coordinates; it
never includes label values.

Duplicate CronJob identities are diagnosed and skipped. Incomplete or failed renders
produce a render-unavailable diagnostic and no comparison. Identical names in distinct
namespaces remain separate. Reordered maps have the same comparison result. This is
static normalized evidence only: it does not render charts, infer labels, query a
cluster, or establish which Jobs exist at runtime.
