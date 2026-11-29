/**
 * The `pii-shield` command: the HTTP service (`serve`), the MCP server (`mcp`) and the configuration check
 * (`doctor`), configured from environment variables (docs/server.md).
 */
import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import type { AsyncDetector } from './detector.js';
import { DetectionError } from './errors.js';
import { GoldFormatError, parseGold } from './eval/gold.js';
import { formatReport, recalls, recognizers, RECOGNIZER_NAMES, runEval, type RecognizerName } from './eval/run.js';
import { nerDetector } from './ner/ner-detector.js';
import { reportToStderr } from './internal/background.js';
import { postgresSchema } from './postgres/index.js';
import { ConfigError, serviceFromEnv } from './server/config.js';
import { envGetter, readNer } from './server/env.js';
import { checkServiceConfig, formatFindings } from './server/doctor.js';
import { type McpHttpHandler, startServer } from './server/http-server.js';
import type { ServiceApi } from './service/service-api.js';
import { generateVaultKey } from './vault/encrypted-vault.js';

const USAGE = `Usage:
  pii-shield serve [--port <port>] [--host <host>]   HTTP service: /v1 (and /mcp if @modelcontextprotocol/sdk is installed)
  pii-shield mcp                                      MCP server over STDIO
  pii-shield mcp --http [--port <port>] [--host <host>]   MCP server over Streamable HTTP (/mcp)
  pii-shield db-schema                                SQL for the Postgres tables (stdout), e.g. | psql "$DATABASE_URL"
  pii-shield generate-key                             A new vault key (32 bytes, base64) to stdout
  pii-shield eval --gold <file.jsonl> [--detectors rules,known,ner,all] [--match exact|overlap] [--json] [--misses]
                  [--fail-below <recall>] [--baseline <report.json> [--max-drop <delta>]]   Recall/precision per type and recognizer
  pii-shield doctor [--connect] [--json] [--host <host>]   Checks the configuration; exit code 1 on errors

Configuration: environment variables (PII_SERVICE_TOKEN, PII_SERVICE_VAULT_KEY, ...), see
https://github.com/waswrongassembled/pii-shield-js/blob/main/docs/server.md`;

/** Runs the CLI; resolves with the exit code once a server stops (or at once on an error). */
export async function main(
  argv: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        port: { type: 'string', short: 'p' },
        host: { type: 'string' },
        http: { type: 'boolean' },
        connect: { type: 'boolean' },
        json: { type: 'boolean' },
        gold: { type: 'string' },
        detectors: { type: 'string' },
        match: { type: 'string' },
        misses: { type: 'boolean' },
        'fail-below': { type: 'string' },
        baseline: { type: 'string' },
        'max-drop': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}\n`);

    return 2;
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (values.help === true || command === undefined) {
    process.stderr.write(`${USAGE}\n`);

    return values.help === true ? 0 : 2;
  }
  if (command === 'generate-key' && positionals.length === 1 && Object.keys(values).length === 0) {
    // A one-off tool: the operator stores the key as a secret (PII_SERVICE_VAULT_KEY, PII_SHIELD_VAULT_KEY).
    const key = generateVaultKey();
    const encoded = Buffer.from(key);
    process.stdout.write(`${encoded.toString('base64')}\n`);
    encoded.fill(0);
    key.fill(0);

    return 0;
  }
  if (command === 'db-schema' && positionals.length === 1 && Object.keys(values).length === 0) {
    // DDL is never run by the service itself: the operator (or the product's migrations) applies it.
    process.stdout.write(postgresSchema());

    return 0;
  }
  if (command === 'eval' && positionals.length === 1) {
    return runEvalCommand(values, env);
  }
  if (command === 'doctor' && positionals.length === 1 && values.http === undefined && values.port === undefined) {
    // Findings name variables, never their values: safe to paste into a ticket.
    const findings = await checkServiceConfig(env, { connect: values.connect === true, host: values.host });
    process.stdout.write(
      values.json === true
        ? `${JSON.stringify({ ok: !findings.some((f) => f.severity === 'error'), findings }, null, 2)}\n`
        : formatFindings(findings),
    );

    return findings.some((f) => f.severity === 'error') ? 1 : 0;
  }
  if (
    positionals.length > 1 ||
    (command !== 'serve' && command !== 'mcp') ||
    (command === 'serve' && values.http === true) ||
    values.connect !== undefined ||
    values.json !== undefined ||
    [
      values.gold,
      values.detectors,
      values.match,
      values.misses,
      values['fail-below'],
      values.baseline,
      values['max-drop'],
    ].some((v) => v !== undefined)
  ) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    process.stderr.write('--port must be a port number.\n');

    return 2;
  }

  let service;
  try {
    service = await serviceFromEnv(env);
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`pii-shield: ${e.message}\n`);

      return 1;
    }
    throw e;
  }
  for (const note of service.notes) {
    process.stderr.write(`pii-shield: ${note}\n`);
  }
  const onError = (error: unknown) => {
    // Name and code only: messages of provider errors may quote the request text.
    reportToStderr(error, 'request');
  };

  if (command === 'mcp' && values.http !== true) {
    const mcp = await loadMcp();
    if (mcp === null) {
      await service.close();

      return 1;
    }
    const server = await mcp.serveStdio(service.api);
    await new Promise<void>((resolve) => {
      server.server.onclose = resolve;
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
    await server.close();
    await service.close();

    return 0;
  }

  const mcp = await loadMcp(command === 'serve');
  if (mcp === null && command === 'mcp') {
    await service.close();

    return 1;
  }
  const server = await startServer({
    api: service.api,
    v1: command === 'serve',
    mcp: mcp === null ? undefined : mcp.createMcpHttpHandler(service.api, { maxBodyBytes: service.maxBodyBytes }),
    allowedHosts: service.allowedHosts,
    maxBodyBytes: service.maxBodyBytes,
    port: port ?? service.port,
    host: values.host ?? service.host,
    onError,
  });
  process.stderr.write(
    `pii-shield: listening on ${server.url}${command === 'serve' ? ' (/v1' : ' ('}${mcp === null ? '' : command === 'serve' ? ', /mcp' : '/mcp'})\n`,
  );
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  process.stderr.write('pii-shield: shutting down\n');
  await server.close();
  await service.close();

  return 0;
}

async function loadMcp(optional = false): Promise<{
  serveStdio: (api: ServiceApi) => Promise<{ close(): Promise<void>; server: { onclose?: (() => void) | undefined } }>;
  createMcpHttpHandler: (api: ServiceApi, options: { maxBodyBytes: number }) => McpHttpHandler;
} | null> {
  try {
    return await import('./mcp/index.js');
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ERR_MODULE_NOT_FOUND') {
      throw e;
    }
    process.stderr.write(
      optional
        ? 'pii-shield: /mcp is off (install @modelcontextprotocol/sdk to enable it)\n'
        : 'pii-shield: the MCP server needs the package "@modelcontextprotocol/sdk" (npm install @modelcontextprotocol/sdk)\n',
    );

    return null;
  }
}

interface EvalFlags {
  gold?: string | undefined;
  detectors?: string | undefined;
  match?: string | undefined;
  json?: boolean | undefined;
  misses?: boolean | undefined;
  'fail-below'?: string | undefined;
  baseline?: string | undefined;
  'max-drop'?: string | undefined;
}

const MAX_GOLD_BYTES = 64 * 1024 * 1024;

/** `pii-shield eval`: numbers only, never text of the gold file (docs/eval.md). */
async function runEvalCommand(flags: EvalFlags, env: Readonly<Record<string, string | undefined>>): Promise<number> {
  const fail = (message: string): number => {
    process.stderr.write(`pii-shield: ${message}\n`);

    return 2;
  };
  if (flags.gold === undefined) {
    return fail('eval needs --gold <file.jsonl>');
  }
  const mode = flags.match ?? 'exact';
  if (mode !== 'exact' && mode !== 'overlap') {
    return fail('--match must be exact or overlap');
  }
  const names = (flags.detectors ?? 'rules,known,all').split(',').map((n) => n.trim());
  if (names.some((n) => !(RECOGNIZER_NAMES as readonly string[]).includes(n))) {
    return fail(`--detectors takes ${RECOGNIZER_NAMES.join(', ')} (comma-separated)`);
  }
  const rate = (value: string | undefined, flag: string): number | null | undefined => {
    if (value === undefined) {
      return undefined;
    }
    const n = Number(value);

    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : (fail(`${flag} must be a number from 0 to 1`), null);
  };
  const failBelow = rate(flags['fail-below'], '--fail-below');
  const maxDrop = rate(flags['max-drop'], '--max-drop');
  if (failBelow === null || maxDrop === null) {
    return 2;
  }
  let gold;
  try {
    // A path in an error message is fine; the content never is.
    if ((await stat(flags.gold)).size > MAX_GOLD_BYTES) {
      return fail('the gold file is larger than 64 MB');
    }
    gold = parseGold(await readFile(flags.gold, 'utf8'));
  } catch (e) {
    if (e instanceof GoldFormatError) {
      return fail(e.message);
    }

    return fail('the gold file cannot be read');
  }
  // The NER detector comes from PII_SHIELD_NER_* (docs/ner.md). Without a URL there is none: `ner` is an
  // error, `all` is then the system without NER.
  let ner: AsyncDetector | undefined;
  try {
    const config = readNer(envGetter(env));
    ner = config === undefined ? undefined : nerDetector(config);
  } catch (e) {
    return fail(e instanceof ConfigError ? e.message : 'the NER configuration is invalid');
  }
  const available = recognizers(ner === undefined ? [] : [ner]);
  const selected = [];
  for (const name of names as RecognizerName[]) {
    const recognizer = available[name];
    if (recognizer === null) {
      return fail('the ner recognizer needs PII_SHIELD_NER_URL and PII_SHIELD_NER_TOKEN');
    }
    selected.push(recognizer);
  }
  let report;
  try {
    report = await runEval(gold, selected, mode);
  } catch (e) {
    // Fail closed: a NER service that does not answer must not produce a report that looks like low recall.
    if (e instanceof DetectionError) {
      return fail(`${e.message} No report was written.`);
    }
    throw e;
  }
  let baseline: Record<string, unknown> | null = null;
  if (flags.baseline !== undefined) {
    try {
      baseline = JSON.parse(await readFile(flags.baseline, 'utf8')) as Record<string, unknown>;
    } catch {
      return fail('the baseline report cannot be read');
    }
  }
  process.stdout.write(
    flags.json === true
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatReport(report, { misses: flags.misses === true }),
  );

  // Gate: recall of the whole system ("all", else the last recognizer) per type and in total.
  const gated = report.recognizers.find((r) => r.recognizer === 'all') ?? report.recognizers.at(-1);
  let failed = false;
  if (failBelow !== undefined && gated !== undefined) {
    for (const [label, recall] of recalls(gated)) {
      if (recall < failBelow) {
        process.stderr.write(`pii-shield: recall of ${label} is below ${String(failBelow)}\n`);
        failed = true;
      }
    }
  }
  if (baseline !== null && gated !== undefined) {
    const before = (baseline['recognizers'] as { recognizer?: string }[] | undefined)?.find(
      (r) => r.recognizer === gated.recognizer,
    ) as typeof gated | undefined;
    if (before === undefined) {
      return fail('the baseline has no report for the same recognizer');
    }
    const previous = new Map(recalls(before));
    for (const [label, recall] of recalls(gated)) {
      const old = previous.get(label);
      if (old !== undefined && old - recall > (maxDrop ?? 0)) {
        process.stderr.write(`pii-shield: recall of ${label} fell from ${old.toFixed(3)} to ${recall.toFixed(3)}\n`);
        failed = true;
      }
    }
  }

  return failed ? 1 : 0;
}
