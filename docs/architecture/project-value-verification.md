# Project value verification

`compareProjectValueVerification` composes the Release and Specialists readback
comparators into one offline result. The caller supplies independently approved
Release and Specialists inputs, one complete inventory for their Project, the
complete milestone observation needed for Release, and each field's observations.
Before comparing, the helper requires both approved inputs and the inventory to
name the same Project and requires the approved item ID lists to contain exactly
the same unique IDs. Item order may differ.

The existing proposal helpers enforce one assignment per approved item. Release
checks exact text or option identity; Specialists checks option membership as a
set. Each field result retains per-item missing observations separately from
observed unequal values. `complete` means both fields were observed for every
approved item. `verified` additionally requires no Release mismatch and every
Specialists value to match. A complete but unequal readback therefore cannot
verify the plan. Explicitly empty specialist assignments can verify when an
empty option list is observed. Observation order does not affect results.

Use one complete inventory snapshot for both fields. Option IDs must resolve in
that inventory; IDs from a different Project are rejected as proposal mappings
or appear as unexpected observed values. The helper is internal to the planner
package and is not exported from its package entry point.

This is a pure comparison. It does not establish approval provenance, Project
membership, freshness, or authorization; those remain caller responsibilities.
It makes no Project writes, remote reads, or receipt publication. Live Project
behavior and owner approval of Specialists writes remain outside this offline
verification.
