# Paged open pull request inventory

`createOpenPrSweep` accepts injected page readers for installations, repositories
and open heads. Installation rows are copied before repository reads begin;
repository IDs are copied before another repository page is requested, and head
identities are copied before the next head page is requested. Repository pages
must identify the requested installation, and open-head pages must identify the
requested repository. Empty pages are valid when they provide a new continuation
value. Continuations are opaque strings; empty and repeated values make a read
incomplete.

The offline tests exercise multiple installations and repositories, multiple
pages, an empty intermediate page, a later page failure, partial admission
progress, isolation of the unaffected installation, and recovery on a subsequent
run. A page failure increments `failed`; heads already admitted remain counted,
and later scopes continue where their boundaries are known. A failed installation
or repository listing cannot establish the remainder of that listing and is
retried on a future run.

Readers are injected and must already be authorized. They remain responsible for
eligibility, access decisions, returning complete pages, and stable identities.
This component makes no GitHub requests and changes no scheduling, storage or
durable admission behavior. Tests use synthetic readers and admission results;
they do not establish live API pagination, production authorization, or
crash-safe enqueue behavior. See [the open-PR sweep overview](open-pr-sweep.md)
for the remaining activation requirements.
