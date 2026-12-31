# FrontendForge compiler and test evidence composition

`evaluateFrontendCompilerTestComposition` composes the existing TypeScript
diagnostic and normalized JUnit evaluators for one complete caller-authorized
installation, repository and head snapshot. The caller remains responsible for
authenticating the execution, establishing current-head scope and verifying each
diagnostic-to-finding and failed-test-to-finding association.

A linked TypeScript error can raise a finding to `static_tool`. A matched failed
Jest or Vitest case can raise it to `test_reproduced`. The composition keeps the
strongest level from either source, returns each original finding once, preserves
stronger existing levels, and does not treat a compiler diagnostic as a test
reproduction. Passing tests and a successful build do not promote findings.

The result reports TypeScript and test-report availability separately. Compiler
setup can be partial; that state is kept distinct from absent compiler output.
When either source is available, the combined card and summary do not claim that
all CI evidence is absent. This offline helper does not authenticate uploads,
run compilers or tests, or establish associations. Live ingestion and trusted
caller behavior remain unproven.
