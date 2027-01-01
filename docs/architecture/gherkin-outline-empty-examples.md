# Gherkin Scenario Outline empty examples

`detectGherkinOutlineEmptyExamples` compares caller parsed Gherkin inventories
across two revisions and reports a linked outline only when it had at least one
concrete data row before and has none now. A stable caller-resolved outline key
and normalized feature path identify the outline across revisions. Header rows
are excluded by contract; counts combine data rows from every `Examples` block.
Moving a row or a block does not affect the effective row count.

## Supported inputs and evidence

The helper accepts bounded parsed outline locations, outline and block
requirement references, data row line numbers, authorized requirement targets,
and explicit inventory, parse, and expansion completeness flags. It does not
parse Gherkin, identify headers, resolve stable keys, or evaluate dynamic
expansion. The caller must set completeness flags only after a complete parse
and known expansion. If either side is incomplete, any referenced target is
ambiguous or missing, or targets are not uniquely authorized, the result is
`incomplete` with no findings. Same-title outlines do not match without the
same stable caller key. An already empty outline is not reported as a loss.

Requirement references are authorized through the existing
`correlateGherkinOutlineTrace` and requirement trace helpers. Findings preserve
only normalized references and prior outline location; feature text and row
values are never emitted. Evidence remains `model_inferred`: this is a
structural executable-case inventory comparison and says nothing about whether
any case ran or passed. The caller remains responsible for authenticating and
authorizing linked targets and binding each inventory to its revision snapshot.
