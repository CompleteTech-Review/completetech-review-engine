# Offline interview round composition

`composeInterviewRound(engagedSpecialists, questions)` in the planner source composes
one to three caller-selected questions. Each has a caller-assigned number from 1 to
999, an engaged specialist ID, prompt, Why it matters, and four options. Each option
has a distinct uppercase letter key, text and nonblank reason. The four labels
Recommended, Standard practice, Caution and Not sure must each occur once; the Not
sure option's text is exactly `Not sure`. These labels are supplied by the caller,
not judgments independently verified by the composer.

The result contains model-compatible `questions`, an `optionMap` keyed by question
number and option letter, and a comment body with a sample `/answer` command. The
existing command parser accepts one to three number-letter pairs. The number range
is narrower than the in-memory model's range because the command grammar stops at 999. The caller must allocate numbers unique across the session, select engaged
specialists and ensure the session can open another round. This function checks
uniqueness within the supplied round and checks ownership against the supplied list;
it does not authenticate that list or inspect session history. The in-memory model
already enforces the cap, ownership, and session-wide uniqueness when opening a round.

All supplied text is restricted to short single-line plain prose, and unsafe markup,
mentions, links and control characters are rejected. This is intentionally stricter
than arbitrary Markdown; callers must prepare acceptable text before composing. The
result is an offline proposal and is not registered or posted. It uses answer commands,
not the separate durable checkbox registration format. A future integration must
handle live authorization, comment verification, persistence, and answer processing;
this does not select specialists, change engagements, grant approval or demonstrate
live service behavior. Shared exports are unchanged.
