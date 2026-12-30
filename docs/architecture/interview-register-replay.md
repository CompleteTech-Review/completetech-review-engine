# Interview register replay

`packages/planner/test/interview-register-replay.test.ts` exercises the local mapping from the checked-in fictional `scoping-v1` corpus to `assembleDraftRegister`. The expected requirement text, stable IDs and answer IDs are declared in the test itself. The corpus is read as fixture data; the test does not add a corpus loader or treat a model response as expected truth. For every project, it checks the fixture labels, builds decided requirements with exact `answer:<id>` origins, and compares the assembled text, status, key and source.

The replay passes the complete identity history to a revision that reorders one requirement, removes another and adds a proposed requirement. The surviving requirement retains its key, the removed identity remains reserved, and the new requirement receives the next key. The test also uses a separate fictional in-memory answer set to check a multi-answer requirement and a conflict whose resolution arrives later; it does not add those answers or claims to the corpus.

This is an offline mapping and identity-replay check. It does not run an interview, infer requirements, validate the truth of a source answer, or establish model quality. The assembler preserves caller-provided statements, origins and statuses; durable identity persistence and any approval decision remain caller responsibilities.
