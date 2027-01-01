# Velero schedule copy coverage

`reviewVeleroScheduleCopyCoverage` evaluates one caller supplied workload identity and
its required volume data within each normalized Velero schedule. The workload object
selection and all required volume data must occur in the same enabled schedule when
`requireCoSelection` is true. Complementary partial schedules remain separate
candidates and cannot combine into a qualifying schedule. The report still lists
required volumes selected by enabled schedules independently from schedules that
jointly select the full requirement. With `requireCoSelection` false, enabled
independent coverage can satisfy the caller's requirement, while the joint schedule
list retains its stricter meaning.

Paused schedules do not count as active protection. Unknown selection, unknown
schedule state, conflicting declarations, or an incomplete inventory preserve an
`unknown` result where those observations could affect the conclusion. Candidate
records identify missing required volumes when workload and volume selections are
explicit. Namespaced workload identities keep equal names in separate namespaces
distinct. Inputs and outputs are bounded to 1,000 schedules and required volumes and
10,000 normalized references.

All results are `model_inferred` assessments of caller supplied declarations. They
do not establish that Velero ran, that backup data exists or is recoverable, or that
selections form a point-in-time-consistent copy. No cluster access, Velero execution,
or retention policy change is performed.
