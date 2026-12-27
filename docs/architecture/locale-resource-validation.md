# Locale resource comparison

`compareLocaleResources` compares already decoded, bounded source and target trees
for explicitly required paths. Paths are arrays of exact property names, so a literal
period is distinct from nesting; there is no namespace, plural or fallback inference.
The caller supplies the target file label, both inventories' completeness and the actual
interpolation delimiters. The validator version is fixed by this implementation,
not supplied by a resource. Duplicate paths are deduplicated and diagnostics are
sorted deterministically. Outputs contain paths and variable names, but no translation
bodies. Treat those identifiers and the file label as potentially sensitive metadata.

A complete target inventory permits a missing-key diagnostic; an incomplete one
makes absence unknown. A missing source path is separately identified if the source
inventory is complete, otherwise it is unknown. Only string leaves are compared.
An object at the required path on either side yields `unsupported-syntax` regardless
of inventory completeness.
The validator compares sets of simple default `{{name}}` and `{{- name}}` variables;
order and repetition do not matter, while escape mode does. Names are case-sensitive
and are not Unicode-normalized. It reports missing and added variables separately,
including both sides of a rename. Each value supports at most 5,000 distinct
name and escape-mode pairs; exceeding that cap is unsupported syntax. Custom delimiters, formatting, nesting and malformed
interpolation are unsupported, not evidence of variable gaps. The caller must
supply the actual configuration; the helper cannot infer whether other custom i18next
settings change these semantics. This is a deliberately conservative subset, not a
complete i18next parser.

Inputs must be decoded plain string/object trees with no arrays, accessors, cycles or
shared object references. Each tree is limited to 20,000 nodes, 32 levels, one million
characters and 100,000 characters per value. There are at most 5,000 required paths,
32 segments per path, 1,024 characters per segment, one million total path characters,
and 20,000 diagnostics. Exceeding a limit or supplying invalid input throws; it is
never reported as a confirmed gap. The function performs no I/O or mutation.

The LocaleGuard manifest already declares `i18next-validation` as a Tier 0 source
and the review contract already caps unverified model claims. This helper does not
run i18next, establish provenance, authorize input, establish inventory completeness,
assign evidence levels, or demonstrate execution in a sandbox. The runtime and tool
pack owners must integrate and pin it, authenticate file and configuration context,
and establish the evidence mapping before any static-tool claim. Other baseline
categories, CLDR coverage, runtime fallback, fetching and CI evidence elevation are
outside this comparison. No live review or CI run is claimed.
