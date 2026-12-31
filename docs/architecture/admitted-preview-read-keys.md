# Admitted preview read keys

`previewAdmittedSuggestions` validates tenant, run and head values into private
primitives before it calls the capture reader. It creates a fresh key object for
each read, so a reader that retains or mutates the first argument cannot change the
second request. Cancellation is checked before entering each read.

The second read is local consistency evidence: its complete stable representation
must match the first validated observation before composition returns a payload.
This check does not establish a live authorization lease or prove that the captured
snapshot belongs to the labeled commit. A failed, revoked or cancelled read returns
no preview payload; a successful dry run retains the reviewed commit and performs
no writes.
