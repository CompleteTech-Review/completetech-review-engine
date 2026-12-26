import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEVELOPER_FIXTURE_TENANT_ID } from '../src/fixtures/billing-scenarios.js';

// These are source-shape checks, not a SQL interpreter. PostgreSQL tests establish
// the actual trigger, transaction, and admission behavior.
const directory = fileURLToPath(new URL('../migrations', import.meta.url));
const migrations = readdirSync(directory)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name) && !name.endsWith('.down.sql'))
  .sort()
  .map((name) => ({
    name,
    sql: readFileSync(join(directory, name), 'utf8').replaceAll('\r\n', '\n'),
  }));
const sqlOf = (prefix: string): string => {
  const found = migrations.find((m) => m.name.startsWith(`${prefix}_`));
  if (!found) throw new Error(`migration ${prefix} is missing`);
  return found.sql;
};

type SqlCommand = { value: string; end: number; formatted: boolean };

// Consume each quoted region as a unit, including tagged dollar quotes and nested
// block comments. The caller decides whether a literal is data or contains SQL.
function* sqlRegions(sql: string) {
  const pattern =
    /(?<comment>--[^\n]*|\/\*)|(?<identifier>"(?:""|[^"])*")|(?<escape>(?<![\w$])[eE]'(?:''|\\[\s\S]|[^'\\])*')|(?<quoted>'(?:''|[^'])*')|(?<dollar>(?<![\w$])\$(?:[a-zA-Z_]\w*)?\$)/g;
  for (let match = pattern.exec(sql); match; match = pattern.exec(sql)) {
    const { comment, identifier, escape, quoted, dollar } = match.groups!;
    let value: string | undefined;
    if (comment === '/*') {
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = pattern.lastIndex;
      let depth = 1;
      while (depth > 0) {
        const delimiter = delimiters.exec(sql);
        if (!delimiter) {
          delimiters.lastIndex = sql.length;
          break;
        }
        depth += delimiter[0] === '/*' ? 1 : -1;
      }
      pattern.lastIndex = delimiters.lastIndex;
    } else if (dollar) {
      const close = sql.indexOf(dollar, pattern.lastIndex);
      if (close < 0) throw new Error('Unclosed dollar quote in migration SQL');
      value = sql.slice(pattern.lastIndex, close);
      pattern.lastIndex = close + dollar.length;
    } else if (escape) {
      value = escape
        .slice(2, -1)
        .replace(/''|\\([\s\S])/g, (_match, char: string | undefined) => char ?? "'");
    } else if (quoted) {
      value = quoted.slice(1, -1).replaceAll("''", "'");
    }
    yield {
      index: match.index,
      end: pattern.lastIndex,
      text: sql.slice(match.index, pattern.lastIndex),
      comment,
      identifier,
      value,
    };
  }
}

function scanSql(sql: string) {
  let code = '';
  let source = '';
  let offset = 0;
  const bodies: { header: string; text: string }[] = [];
  const commands: SqlCommand[] = [];
  for (const region of sqlRegions(sql)) {
    const before = sql.slice(offset, region.index);
    source += before + (region.comment ? ' ' : region.text);
    code += before;
    offset = region.end;
    if (region.comment) {
      code += ' ';
    } else if (region.identifier) {
      // Keep simple quoted names available for matching without scanning their contents.
      code += /^"[a-z_][\w$]*"$/.test(region.identifier) ? region.identifier : '"?"';
    } else if (region.value !== undefined) {
      const header = code.slice(code.lastIndexOf(';') + 1);
      const execute = /(?<![\w$])EXECUTE\b\s*(?:(?:pg_catalog\.)?(format)\s*\(\s*)?$/i.exec(header);
      if (
        /^\s*(?:DO(?:\s+LANGUAGE\s+\w+)?|CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b[\s\S]*\bAS)\s*$/i.test(
          header,
        )
      ) {
        bodies.push({ header, text: region.value });
      } else if (execute) {
        commands.push({ value: region.value, end: region.end, formatted: Boolean(execute[1]) });
      }
      code += "''";
    }
  }
  const tail = sql.slice(offset);
  return { code: code + tail, source: source + tail, bodies, commands };
}

// Substitute single string literals after removing SQL comments. Leave runtime
// expressions as placeholders so the scan can still inspect named targets.
function formatSql(template: string, tail: string): string {
  const regions = new Map(Array.from(sqlRegions(tail), (region) => [region.index, region]));
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < tail.length; i++) {
    const region = regions.get(i);
    if (region) {
      i = region.end - 1;
      continue;
    }
    const char = tail[i];
    if (depth === 0 && (char === ',' || char === ')')) {
      args.push(tail.slice(start, i));
      if (char === ')') break;
      start = i + 1;
    } else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
  }
  let position = 0;
  return template.replace(
    /%%|%(?:(\d+)\$)?([ILs])/g,
    (placeholder, index: string, kind: string) => {
      if (placeholder === '%%') return '%';
      position = index ? Number(index) : position + 1;
      // The initial comma separates the template from argument 1.
      const arg = scanSql(args[position] ?? '').source.trim();
      const literal = sqlRegions(arg).next().value;
      if (literal?.text !== arg || literal.value === undefined) return placeholder;
      if (kind === 'I') return '"' + literal.value.replaceAll('"', '""') + '"';
      if (kind === 'L') return "'" + literal.value.replaceAll("'", "''") + "'";
      return literal.value;
    },
  );
}

function* executableSql(sql: string): Generator<string> {
  const { code, bodies, commands } = scanSql(sql);
  yield code;
  for (const body of bodies) yield* executableSql(body.text);
  for (const command of commands) {
    const text = command.formatted
      ? formatSql(command.value, sql.slice(command.end))
      : command.value;
    yield* executableSql(text);
  }
}

function triggerFunction({ bodies }: ReturnType<typeof scanSql>, name: string) {
  const declaration = new RegExp(
    String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${name}\s*\(\s*\)\s+RETURNS\s+trigger\b`,
    'i',
  );
  const body = bodies.find(({ header }) => declaration.test(header));
  if (!body) throw new Error(`Missing trigger function ${name}`);
  return body;
}

function checkMutationGuard(
  sql: ReturnType<typeof scanSql>,
  name: string,
  exception: string,
): void {
  const { source } = scanSql(triggerFunction(sql, name).text);
  const body = String.raw`^\s*BEGIN\s+RAISE\s+EXCEPTION\s+${exception}\s*;\s*(?:RETURN\s+NULL\s*;\s*)?END\s*;\s*$`;
  expect(source, `${name} must raise an unconditional exception`).toMatch(new RegExp(body, 'i'));
}

function checkAppendOnly(usageSql: string, billingSql: string): void {
  const usage = scanSql(usageSql);
  for (const [table, fn] of [
    ['usage_events', 'prevent_usage_event_mutation'],
    ['usage_settlements', 'prevent_usage_settlement_mutation'],
  ] as const) {
    expect(usage.code).toContain(
      `CREATE TRIGGER ${table}_append_only\n  BEFORE UPDATE OR DELETE ON ${table}\n  FOR EACH ROW\n  EXECUTE FUNCTION ${fn}()`,
    );
    expect(usage.code).toContain(
      `CREATE TRIGGER ${table}_prevent_truncate\n  BEFORE TRUNCATE ON ${table}\n  FOR EACH STATEMENT\n  EXECUTE FUNCTION ${fn}()`,
    );
    checkMutationGuard(usage, fn, `'${table} are append-only'`);
  }
  const billing = scanSql(billingSql);
  const block = billing.bodies.find(({ header }) => /^\s*DO\b/i.test(header));
  // Match the whole block so control flow cannot skip either table or guard.
  const rlsSetup = String.raw`EXECUTE\s+format\(\s*'(?:ALTER TABLE %I (?:ENABLE|FORCE) ROW LEVEL SECURITY|CREATE POLICY [^';]+)'\s*,\s*t(?:\s*,\s*current_schema\(\))*\s*\)\s*;`;
  const triggerSetup = [
    String.raw`^\s*DECLARE\s+t\s+text\s*;\s*BEGIN\s+`,
    String.raw`FOREACH\s+t\s+IN\s+ARRAY\s+ARRAY\s*\[\s*'review_unit_quotes'\s*,\s*'credit_ledger_entries'\s*\]\s*LOOP\s+`,
    String.raw`EXECUTE\s+format\(\s*'CREATE TRIGGER billing_history_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prevent_billing_history_mutation\(\)'\s*,\s*t\s*\)\s*;`,
    String.raw`EXECUTE\s+format\(\s*'CREATE TRIGGER billing_history_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_billing_history_mutation\(\)'\s*,\s*t\s*\)\s*;`,
    String.raw`(?:${rlsSetup}\s*)*END\s+LOOP\s*;\s*END\s*;?\s*$`,
  ].join(String.raw`\s*`);
  expect(scanSql(block?.text ?? '').source, 'install both billing guards for both tables').toMatch(
    new RegExp(triggerSetup),
  );
  checkMutationGuard(
    billing,
    'prevent_billing_history_mutation',
    String.raw`'% is append-only'\s*,\s*TG_TABLE_NAME\s+USING\s+ERRCODE\s*=\s*'23514'`,
  );
}

function checkLaterChanges(sql: string, trigger: string, table: string, fn: string): void {
  const identifier = (name: string) => String.raw`(?:"${name}"|${name}(?![\w$]))`;
  const anyIdentifier = String.raw`(?:[\w$]+|"[^"]+"|%(?:\d+\$)?[Is])`;
  const schema = String.raw`${anyIdentifier}\s*\.\s*`;
  const relation = String.raw`(?:${schema})?${identifier(table)}`;
  const triggerName = identifier(trigger);
  const routine = String.raw`(?:${schema})?${identifier(fn)}`;
  // Skip preceding drop targets, including signatures with commas in their argument types.
  const otherRoutine = String.raw`(?:${schema})?${anyIdentifier}(?:\s*\((?:[^();]|\([^();]*\))*\))?`;
  const triggerAction = String.raw`(?:DISABLE|ENABLE\s+(?:REPLICA|ALWAYS))\s+TRIGGER\s+(?:${triggerName}|(?:ALL|USER)(?![\w$]))`;
  const changes = [
    String.raw`\bDROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?${triggerName}\s+ON\s+${relation}`,
    String.raw`\bALTER\s+TRIGGER\s+${triggerName}\s+ON\s+${relation}`,
    String.raw`\bCREATE\s+OR\s+REPLACE\s+TRIGGER\s+${triggerName}\s+[^;]*?\bON\s+${relation}`,
    String.raw`\bDROP\s+(?:FUNCTION|ROUTINE)\s+(?:IF\s+EXISTS\s+)?(?:${otherRoutine}\s*,\s*)*${routine}(?:\s*\(\s*\))?(?=\s*(?:,|;|$|(?:CASCADE|RESTRICT)\b))`,
    String.raw`\bCREATE\s+OR\s+REPLACE\s+FUNCTION[^;]*\b${fn}\b`,
    // A trigger-state action can follow other table actions.
    String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${relation}\s*(?:\*\s*)?(?:[^;]*,\s*)?${triggerAction}`,
  ].map((pattern) => new RegExp(pattern, 'i'));
  for (const code of executableSql(sql)) {
    for (const change of changes) expect(code).not.toMatch(change);
  }
}

function checkUsageInsert(body: ReturnType<typeof scanSql>, functionText: string): void {
  const inserts = body.commands.filter(({ value }) => /^\s*INSERT\s+INTO\b/i.test(value));
  expect(inserts, 'the posting function must execute one usage INSERT').toHaveLength(1);
  const insert = inserts[0]!;
  const statement =
    /^\s*INSERT\s+INTO\s+%I\s*\.\s*usage_events\s*\(([^()]*)\)\s*VALUES\s*\(([^()]*)\)\s*$/i;
  const match = statement.exec(scanSql(insert.value).source);
  if (!match)
    throw new Error('Expected an INSERT into usage_events with explicit columns and values');
  const columns = match[1]!.split(',').map((column) => column.trim().toLowerCase());
  const values = match[2]!.split(',').map((value) => value.trim());
  expect(new Set(columns).size).toBe(columns.length);
  expect(values).toHaveLength(columns.length);
  expect(Object.fromEntries(columns.map((column, index) => [column, values[index]]))).toEqual({
    tenant_id: '$1',
    reservation_id: '$2',
    review_run_id: '$3',
    kind: "'review'",
    units: '1',
    cost_micros: '0',
    idempotency_key: '$4',
    details: '$5',
  });
  expect(insert.formatted).toBe(true);
  expect(scanSql(functionText.slice(insert.end)).source).toMatch(
    /^\s*,\s*TG_TABLE_SCHEMA\s*\)\s*USING\s+NEW\.tenant_id\s*,\s*reservation\s*,\s*NEW\.review_run_id\s*,\s*'developer-mock-usage:'\s*\|\|\s*NEW\.review_run_id::text\s*,\s*jsonb_build_object\s*\(/i,
  );
}

function checkPosting(sqlText: string): void {
  const sql = scanSql(sqlText);
  expect(sql.code).toContain(
    'CREATE TRIGGER developer_mock_usage_after_receipt AFTER INSERT ON review_execution_evidence\n  FOR EACH ROW EXECUTE FUNCTION post_developer_mock_usage()',
  );
  expect(sql.code).toContain('REVOKE ALL ON FUNCTION post_developer_mock_usage() FROM PUBLIC');
  expect(sql.code).not.toMatch(/GRANT\s+(INSERT|UPDATE|DELETE)/i);
  const posting = triggerFunction(sql, 'post_developer_mock_usage');
  expect(posting.header).toContain('SECURITY DEFINER SET search_path = pg_catalog');
  const body = scanSql(posting.text);
  expect(body.source).toContain(
    `IF NEW.tenant_id <> '${DEVELOPER_FIXTURE_TENANT_ID}'::uuid THEN\n    RETURN NEW;`,
  );
  expect(body.code).toContain('context_tenant IS DISTINCT FROM NEW.tenant_id');
  expect(body.source).toContain("'developer mock ledger binding rejected'");
  const reservationLookup = body.commands.find(({ value }) =>
    /^\s*SELECT\s+id\s+FROM\s+%I\.usage_reservations\b/i.test(value),
  );
  expect(reservationLookup?.value).toMatch(
    /WHERE tenant_id=\$1 AND review_run_id=\$2 AND account_id=\$3 AND idempotency_key=\$4 AND requested_units=1 AND requested_cost_micros=0 AND status='reserved'\s*$/,
  );
  expect(reservationLookup?.formatted).toBe(true);
  expect(scanSql(posting.text.slice(reservationLookup!.end)).source).toMatch(
    /^\s*,\s*TG_TABLE_SCHEMA\s*\)\s+INTO reservation USING NEW\.tenant_id, NEW\.review_run_id,/,
  );
  expect(body.source).toContain("'developer mock reservation unavailable'");
  checkUsageInsert(body, posting.text);
}

describe('ledger migration source contracts', () => {
  it('contains active append-only trigger definitions bound to guard functions', () => {
    checkAppendOnly(sqlOf('0010'), sqlOf('0052'));
  });

  it('rejects commented-out or wrongly bound guards', () => {
    const usage = sqlOf('0010');
    const billing = sqlOf('0052');
    const definition =
      'CREATE TRIGGER usage_events_prevent_truncate\n  BEFORE TRUNCATE ON usage_events\n  FOR EACH STATEMENT\n  EXECUTE FUNCTION prevent_usage_event_mutation();';
    expect(usage).toContain(definition);
    expect(() =>
      checkAppendOnly(usage.replace(definition, `/* ${definition} */`), sqlOf('0052')),
    ).toThrow();
    expect(() =>
      checkAppendOnly(
        usage.replace(definition, `COMMENT ON TABLE usage_events IS '${definition}';`),
        billing,
      ),
    ).toThrow();
    expect(() =>
      checkAppendOnly(
        usage.replace(
          definition,
          definition.replace('prevent_usage_event_mutation', 'wrong_guard'),
        ),
        sqlOf('0052'),
      ),
    ).toThrow();
    for (const trigger of ['billing_history_append_only', 'billing_history_no_truncate']) {
      const execution = `EXECUTE format('CREATE TRIGGER ${trigger}`;
      expect(billing).toContain(execution);
      expect(() =>
        checkAppendOnly(usage, billing.replace(execution, execution.replace('EXECUTE', 'PERFORM'))),
      ).toThrow();
    }
    const binding =
      'billing_history_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_billing_history_mutation()';
    expect(billing).toContain(binding);
    expect(() =>
      checkAppendOnly(
        usage,
        billing.replace(
          binding,
          binding.replace('prevent_billing_history_mutation', 'wrong_guard'),
        ),
      ),
    ).toThrow();
  });

  it.each([
    ["EXIT WHEN t = 'review_unit_quotes';", 'END LOOP;'],
    ['EXIT;', "EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY'"],
    ['RETURN;', 'FOREACH t IN ARRAY'],
  ])('rejects %s before %s in billing trigger setup', (statement, before) => {
    const billing = sqlOf('0052');
    expect(billing).toContain(before);
    expect(() =>
      checkAppendOnly(sqlOf('0010'), billing.replace(before, `${statement}\n  ${before}`)),
    ).toThrow();
  });

  it('allows comments in the billing trigger setup', () => {
    const billing = sqlOf('0052');
    expect(billing).toContain('END LOOP;');
    checkAppendOnly(
      sqlOf('0010'),
      billing.replace('END LOOP;', "/* EXIT WHEN t = 'review_unit_quotes'; */\n  END LOOP;"),
    );
  });

  it('rejects an append-only exception that runs only on UPDATE', () => {
    const billing = sqlOf('0052');
    const raise = "RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';";
    expect(billing).toContain(raise);
    const updateOnly = `IF TG_OP = 'UPDATE' THEN\n    ${raise}\n  END IF;\n  RETURN OLD;`;
    expect(() => checkAppendOnly(sqlOf('0010'), billing.replace(raise, updateOnly))).toThrow();
  });

  it('rejects a billing exception outside the bound guard', () => {
    const billing = sqlOf('0052');
    const raise = "RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';";
    expect(billing).toContain(raise);
    const decoy = `CREATE FUNCTION other_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${raise} END; $$;`;
    expect(() =>
      checkAppendOnly(sqlOf('0010'), `${billing.replace(raise, 'RETURN OLD;')}\n${decoy}`),
    ).toThrow();
  });

  it('rejects a usage exception outside the bound guard', () => {
    const usage = sqlOf('0010');
    const raise = "RAISE EXCEPTION 'usage_events are append-only';";
    expect(usage).toContain(raise);
    const decoy = `CREATE FUNCTION other_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${raise} END; $$;`;
    expect(() => checkAppendOnly(`${usage.replace(raise, '')}\n${decoy}`, sqlOf('0052'))).toThrow();
  });

  it('detects later changes to ledger guards and the posting trigger', () => {
    const guards = [
      ['0010', 'usage_events_append_only', 'usage_events', 'prevent_usage_event_mutation'],
      ['0010', 'usage_events_prevent_truncate', 'usage_events', 'prevent_usage_event_mutation'],
      [
        '0010',
        'usage_settlements_append_only',
        'usage_settlements',
        'prevent_usage_settlement_mutation',
      ],
      [
        '0010',
        'usage_settlements_prevent_truncate',
        'usage_settlements',
        'prevent_usage_settlement_mutation',
      ],
      ...['review_unit_quotes', 'credit_ledger_entries'].flatMap((table) =>
        ['billing_history_append_only', 'billing_history_no_truncate'].map((trigger) => [
          '0052',
          trigger,
          table,
          'prevent_billing_history_mutation',
        ]),
      ),
      [
        '0062',
        'developer_mock_usage_after_receipt',
        'review_execution_evidence',
        'post_developer_mock_usage',
      ],
    ];
    for (const [version, trigger, table, fn] of guards) {
      for (const migration of migrations.filter((m) => m.name.slice(0, 4) > version!)) {
        checkLaterChanges(migration.sql, trigger!, table!, fn!);
      }
    }
    for (const change of [
      'DROP TRIGGER developer_mock_usage_after_receipt ON review_execution_evidence;',
      'CREATE OR REPLACE TRIGGER developer_mock_usage_after_receipt AFTER UPDATE ON review_execution_evidence FOR EACH ROW EXECUTE FUNCTION post_developer_mock_usage();',
      'ALTER TABLE review_execution_evidence DISABLE TRIGGER ALL;',
      'CREATE OR REPLACE FUNCTION post_developer_mock_usage() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql;',
    ]) {
      expect(() =>
        checkLaterChanges(
          change,
          'developer_mock_usage_after_receipt',
          'review_execution_evidence',
          'post_developer_mock_usage',
        ),
      ).toThrow();
    }
  });

  it.each([
    'ALTER TABLE ONLY review_execution_evidence DISABLE TRIGGER developer_mock_usage_after_receipt;',
    'ALTER TABLE IF EXISTS ONLY billing.review_execution_evidence DISABLE TRIGGER USER;',
    'ALTER TABLE IF EXISTS "billing--schema"."review_execution_evidence" ENABLE REPLICA TRIGGER "developer_mock_usage_after_receipt";',
    'ALTER TABLE review_execution_evidence * SET (fillfactor = 80), DISABLE TRIGGER ALL;',
    'ALTER TRIGGER "developer_mock_usage_after_receipt" ON review_execution_evidence RENAME TO other_trigger;',
    'CREATE OR REPLACE TRIGGER "developer_mock_usage_after_receipt" AFTER UPDATE ON review_execution_evidence FOR EACH ROW EXECUTE FUNCTION post_developer_mock_usage();',
  ])('detects later trigger changes in %s', (change) => {
    expect(() =>
      checkLaterChanges(
        change,
        'developer_mock_usage_after_receipt',
        'review_execution_evidence',
        'post_developer_mock_usage',
      ),
    ).toThrow();
  });

  it('allows unrelated tables and triggers and trigger keywords in a table action value', () => {
    const change = `ALTER TABLE ONLY review_execution_evidence
      ADD COLUMN note text DEFAULT 'example, DISABLE TRIGGER ALL',
      DISABLE TRIGGER other_trigger;
      ALTER TABLE ONLY review_execution_evidence_archive SET (fillfactor = 80), DISABLE TRIGGER ALL;`;
    expect(() =>
      checkLaterChanges(
        change,
        'developer_mock_usage_after_receipt',
        'review_execution_evidence',
        'post_developer_mock_usage',
      ),
    ).not.toThrow();
  });

  const billingGuard = 'prevent_billing_history_mutation';

  it.each([
    `DROP ROUTINE IF EXISTS ${billingGuard}() CASCADE;`,
    `DROP ROUTINE other_routine(numeric(10, 2)), "billing-schema"."${billingGuard}" CASCADE;`,
    `DO $$ BEGIN EXECUTE format('DROP ROUTINE %I.%I() CASCADE', current_schema(), '${billingGuard}'); END $$;`,
    `DROP FUNCTION IF EXISTS public.${billingGuard}() CASCADE;`,
    `DO $$ BEGIN EXECUTE format('DROP FUNCTION %s.${billingGuard}() CASCADE', quote_ident(current_schema())); END $$;`,
  ])('detects a forward migration dropping the billing guard in %s', (change) => {
    expect(() =>
      checkLaterChanges(
        change,
        'billing_history_append_only',
        'credit_ledger_entries',
        billingGuard,
      ),
    ).toThrow();
  });

  it('allows routine drops that do not target a guard', () => {
    const change = `DROP ROUTINE "${billingGuard}".other_routine(), ${billingGuard}_old();
      DROP ROUTINE other_routine(int, ${billingGuard}, int);`;
    expect(() =>
      checkLaterChanges(
        change,
        'billing_history_append_only',
        'credit_ledger_entries',
        billingGuard,
      ),
    ).not.toThrow();
  });

  const receiptTrigger = 'developer_mock_usage_after_receipt';
  const receiptTable = 'review_execution_evidence';
  const postingFunction = 'post_developer_mock_usage';
  const dropReceiptTrigger = `DROP TRIGGER ${receiptTrigger} ON ${receiptTable}`;

  it.each([
    `COMMENT ON TABLE ${receiptTable} IS 'Don''t use ${dropReceiptTrigger};';`,
    `COMMENT ON TABLE ${receiptTable} IS $doc$${dropReceiptTrigger};$doc$;`,
    String.raw`COMMENT ON TABLE ${receiptTable} IS E'Don\'t use ${dropReceiptTrigger};';`,
    `DO $$ BEGIN RAISE NOTICE '${dropReceiptTrigger};'; END $$;`,
    `DO $$ BEGIN EXECUTE $cmd$COMMENT ON TABLE ${receiptTable} IS '${dropReceiptTrigger};'$cmd$; END $$;`,
    `DO $$ BEGIN EXECUTE format('COMMENT ON TABLE %I IS %L', '${receiptTable}', '${dropReceiptTrigger};'); END $$;`,
  ])('allows DDL wording in quoted text in %s', (change) => {
    expect(() =>
      checkLaterChanges(change, receiptTrigger, receiptTable, postingFunction),
    ).not.toThrow();
  });

  it.each([
    `DO $$ BEGIN EXECUTE '${dropReceiptTrigger}'; END $$;`,
    `DO $body$ BEGIN EXECUTE $cmd$${dropReceiptTrigger}$cmd$; END $body$;`,
    `DO $$ BEGIN EXECUTE format('ALTER TABLE %I.${receiptTable} DISABLE TRIGGER ${receiptTrigger}', current_schema()); END $$;`,
    `DO $$ BEGIN EXECUTE format('DROP TRIGGER IF EXISTS %3$I ON %1$I.%2$I', current_schema(), '${receiptTable}', '${receiptTrigger}'); END $$;`,
  ])('detects trigger changes in dynamic SQL in %s', (change) => {
    expect(() =>
      checkLaterChanges(change, receiptTrigger, receiptTable, postingFunction),
    ).toThrow();
  });

  const usageTrigger = 'usage_events_append_only';
  const usageTable = 'usage_events';
  const usageGuard = 'prevent_usage_event_mutation';
  const disableUsageTrigger = (args: string) =>
    `DO $$ BEGIN EXECUTE format('ALTER TABLE %I DISABLE TRIGGER %I', ${args}); END $$;`;

  it.each([
    `'${usageTable}', /* row-mutation guard */ '${usageTrigger}'`,
    `'${usageTable}', '${usageTrigger}' -- row-mutation guard\n`,
    `/* outer /* , ) */ comment */ '${usageTable}' /* ledger */, '${usageTrigger}'`,
  ])('detects a formatted trigger change with comments in %s', (args) => {
    expect(() =>
      checkLaterChanges(disableUsageTrigger(args), usageTrigger, usageTable, usageGuard),
    ).toThrow();
  });

  it.each([`'${usageTrigger}' /* prefix */ || '_archive'`, `'${usageTrigger}/* suffix */'`])(
    'allows an unrelated trigger name from format argument %s',
    (arg) => {
      expect(() =>
        checkLaterChanges(
          disableUsageTrigger(`'${usageTable}', ${arg}`),
          usageTrigger,
          usageTable,
          usageGuard,
        ),
      ).not.toThrow();
    },
  );

  it('checks the fixture posting source and run-bound reservation lookup', () => {
    checkPosting(sqlOf('0062'));
  });

  it.each([
    ['swapped usage columns', 'kind,units,cost_micros', 'kind,cost_micros,units'],
    ['different insert target', 'INTO %I.usage_events', 'INTO %I.usage_event_copy'],
    ['swapped reservation and run parameters', 'VALUES ($1,$2,$3,', 'VALUES ($1,$3,$2,'],
    ['unexecuted usage INSERT', "EXECUTE format('INSERT INTO", "PERFORM format('INSERT INTO"],
  ])('rejects %s in the posting INSERT', (_label, original, replacement) => {
    const sql = sqlOf('0062');
    expect(sql).toContain(original);
    expect(() => checkPosting(sql.replace(original, replacement))).toThrow();
  });

  it('allows usage columns to be reordered with their values', () => {
    const sql = sqlOf('0062');
    expect(sql).toContain('kind,units,cost_micros');
    expect(sql).toContain("''review'',1,0");
    checkPosting(
      sql
        .replace('kind,units,cost_micros', 'kind,cost_micros,units')
        .replace("''review'',1,0", "''review'',0,1"),
    );
  });

  it('rejects a wrong fixture, missing run predicate, and commented receipt trigger', () => {
    const sql = sqlOf('0062');
    expect(() =>
      checkPosting(
        sql.replace(DEVELOPER_FIXTURE_TENANT_ID, '00000000-0000-0000-0000-000000000000'),
      ),
    ).toThrow();
    expect(() => checkPosting(sql.replace(' AND review_run_id=$2', ''))).toThrow();
    const trigger =
      'CREATE TRIGGER developer_mock_usage_after_receipt AFTER INSERT ON review_execution_evidence\n  FOR EACH ROW EXECUTE FUNCTION post_developer_mock_usage();';
    expect(sql).toContain(trigger);
    expect(() => checkPosting(sql.replace(trigger, `/* ${trigger} */`))).toThrow();
  });
});
