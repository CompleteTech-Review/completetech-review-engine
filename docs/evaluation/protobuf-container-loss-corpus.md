# ReleaseGuard protobuf container loss corpus v1

`fixtures/evaluation/protobuf-container-loss-corpus-v1/corpus.json` contains seven fictional pairs of normalized protobuf inventories. The hand-written labels cover a whole message and service removed in the same revision, repeated short names in separate packages, a declaration moved to another source file while retaining its full name, member-only edits inside retained containers, a restored head, and incomplete or unknown inventories on either side. The combined removal case includes the original source reference for each removed declaration.

The focused replay command is:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/protobuf-container-loss-corpus.test.ts
```

On complete comparisons, message removals scored 1 true positive, 0 extras, and 0 misses (precision 1/1; recall 1/1). Service removals scored 1 true positive, 0 extras, and 0 misses (precision 1/1; recall 1/1). Four incomplete or unknown cases were checked against their exact uncertainty notices; incomplete or unknown head inventories produced no removal claims. An intentionally changed full-name label scored 0 true positives, 1 extra, and 1 miss, showing the one-to-one matcher detects label drift.

The results describe only this small synthetic corpus and the normalized inventory comparators. They do not evaluate descriptor extraction, compiler output, registries, or generated clients. The corpus does not change production behavior or establish a quality floor.
