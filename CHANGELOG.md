# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.1] - 2027-01-02

### Fixed

- `BirthDateNearDetector`: a date after a birth label no longer counts when a placeholder (or the residual check's filler) stands between them. The birth date is then already masked, and the next date (issue date, letter date) is another one. Before, the residual check reported these dates and held back texts whose birth date had been masked correctly.

## [0.6.0] - 2027-01-02

### Added

- `MrzDetector` (default detectors and residual check): reads the machine-readable zone of passports and identity cards (ICAO Doc 9303, TD1/TD2/TD3) and finds the document number (`ID_DOCUMENT`, with its check digit), the birth date (`BIRTH_DATE`, `YYMMDD` with its check digit) and the name (`PERSON`). Fields are found by their structure and the 7-3-1 check digits; OCR line breaks, spaces inside a line and an extra character in the number do not matter. A number with a wrong check digit is still found, with confidence 0.8. Fail closed: in a zone with at least 12 digits, a field the structure does not explain (misread by OCR) is masked too, with confidence 0.6. A name only counts in a zone where a number or birth date was found.
- `BirthDateNearDetector` (default detectors and residual check): a birth date up to 80 characters after a birth label, as on the multilingual data pages of identity documents (`Geburtstag/Date of birth/Date de naissance (4) … 12.08.1974`). Labels: Geburtsdatum, Geburtstag, geb., geboren, Date of birth, Birth date, Date de naissance, Data di nascita, Fecha de nacimiento, DOB. Only the first date after the label, only possible dates from 1900 to the current year, confidence 0.85. `BirthDateDetector` keeps the PHP rule.

### Changed

- Behaviour change: the default detectors find more. Dates after a birth label further away and all fields of a machine-readable zone are now masked.
- `IdDocumentDetector`: in a number of the German document form near a document word, an `O` after the first character counts as the digit 0, as OCR often confuses them (`Passport No. P D C8FG31MO5`).
- `IdDocumentDetector`: the row of a passport data page (document type `P`, issuing state, number) near a document word is read even when a letter of the number is misread, as long as it has a digit. Confidence 0.8.
- `BirthDateNearDetector`: a dot with OCR spaces around it (`12 . 08 .1974`) separates day, month and year; in a table with the label in the header row, a date up to 200 characters after it counts if it lies before the current year.
- `docs/RELEASING.md`: versioning rules. The README no longer states a version; a test checks that the version lives only in `package.json`.

## [0.5.3] - 2026-12-31

### Fixed

- `IdDocumentDetector`: a number in the German document form (nine characters from the serial alphabet, starting with a letter, at least one digit, upper case) is also found when a document word (Personalausweis, Ausweis, Reisepass, Reisedokument, Pass-Nr., Passport, Passeport) stands up to 80 characters before it, not only right before it. This covers table layouts (`Dokumentenart: Reisepass  Dokumentennummer: …`), labels split by other fields and the multilingual headers of a passport data page, and numbers with a single digit. Confidence 0.8, or 1 with a matching separate check digit. Applies to redaction and to the residual check.

## [0.5.2] - 2026-12-30

### Fixed

- `IbanDetector`: an IBAN-shaped value of AT, DE, CH or LI whose checksum does not match or whose length is one character off (a digit dropped or misread by OCR, a typo) is still found, with confidence 0.6, instead of being dropped. AT and DE need digits only after the check digits; other countries still need a valid checksum. This applies to redaction and to the residual check. Deviation from the PHP package, see docs/DEVIATIONS.md.

## [0.5.1] - 2026-12-30

### Fixed

- An address span that ends right before a postcode and place (`Musterweg 12` followed by ` 1234 Beispielort`, on the same line with or without a comma, or on the next line) takes them in, whichever detector found it (NER, known values, rules). Before, the place of residence stayed readable. AT 4-digit and DE 5-digit postcodes, optionally with country prefix; an amount, time or month after the number is no postcode.
- `PostalAddressDetector`: a one-line address inside running text is also found without the comma between house number and postcode (`wohnhaft in Musterweg 12 1234 Beispielort`).

## [0.5.0] - 2026-12-13

### Added

- `ID_DOCUMENT` (placeholder `⟦ID_DOCUMENT_1⟧`) and `IdDocumentDetector`, part of the default detectors: identity card, passport and driving licence numbers of Germany and Austria after a context word; the German 7-3-1 check digit raises the confidence, a wrong one does not drop the finding (#41).
- `checkResidual(text, { knownValues, allowlist, keepAuthorityContacts })` and `POST /v1/verify`: a second look without NER, model or learned types, only deterministic patterns and known values. Placeholders do not count; the result holds types and positions, never values (#42).
- `pii-shield eval --gold <file.jsonl> [--detectors rules,known,ner,all] [--match exact|overlap] [--json] [--misses] [--fail-below <recall>] [--baseline <report.json> [--max-drop <delta>]]` (#32): recall, precision, missed and false alarms per type (person, address, IBAN, tax number, file number, customer number, organization, other) and per recognizer, plus run time per 1,000 characters. Output is numbers, ids, types and offsets only, never text of the gold file; an invalid gold file is reported by line and rule without a quote. `ner` needs the NER service (see below). Synthetic gold set `fixtures/eval/gold.jsonl` (42 letters). See docs/eval.md.
- `nerDetector({ url, token, labels, threshold, timeoutMs, chunkSize })` (#30): an async detector that asks a NER service for names, addresses and (optionally) organizations. Long texts go out in overlapping chunks; fail closed (unreachable, timeout, HTTP error, unusable answer: `DetectionError`); no plain text, URL or token in messages, no `cause`. `NER_LABELS`, `DEFAULT_NER_LABELS`. Server: `PII_SHIELD_NER_URL` (+ `PII_SHIELD_NER_TOKEN`, `_LABELS`, `_THRESHOLD`, `_TIMEOUT_MS`) adds it to `"detection": "model" | "both"`; `pii-shield doctor` checks it (`--connect` calls the sidecar's `/v1/health`). The GLiNER sidecar is in `ner/` (Python, own Dockerfile, model pinned by commit at build time, no network at run time, no text in logs). See docs/ner.md.
- `pii-shield eval --detectors ner`: measures the NER detector, configured from `PII_SHIELD_NER_URL`/`_TOKEN`/`_LABELS`/`_THRESHOLD`/`_TIMEOUT_MS`; with a URL set, `all` includes it. Without a URL, `ner` is an error (exit 2). Fail closed: an unreachable or misbehaving service ends the run with exit 2 and no report. No text, URL or token in the output. See docs/ner.md.

### Changed

- Known values also match variants of punctuation, hyphens and spacing, words divided at a line end and differently grouped numbers; `_` separates words (#43).
- The service accepts texts of up to 1,000,000 characters (before: 100,000) and gives the model or NER service the text in sections, each with its own time limit (#45).
- `PostalAddressDetector` (DE/AT, #31) finds house numbers with a suffix or range (`12a`, `12-14`), Austrian staircase and door (`Stg. 2/Top 5`, `Stiege 2, Tür 14`), `Postfach`, a `c/o` line in front of the street, postcodes with a country prefix (`AT-`, `DE-`), and a one-line address inside running text (after a comma, colon or `wohnhaft`, street word ending in -straße, -weg, -gasse, -platz, ...). A postcode followed by an amount, a time or a month is no address. One-line addresses at the start of a line and everything in an authority's letterhead are treated as before. Deviation from the PHP package, see docs/DEVIATIONS.md.

### Fixed

- A known value no longer stays in the text when another finding overlaps a part of it, nor because of decomposed accents, soft hyphens or zero-width characters (#43).
- Field labels, role words and blank form lines reported by a guessing detector (NER, model, salutation, address) give no placeholder (#44).
- A NER span no longer displaces an overlapping rule hit of a fixed form (IBAN, tax number, phone, e-mail, plate, birth date, ...) (#39). The rule hit stays whole; the NER span is cut at it and keeps the parts outside, so the text around stays covered. Person and address rules still compete with NER by length. Without NER entities nothing changes (PHP parity of the rule-only system is untouched). See docs/ner.md.

## [0.4.0] - 2026-11-23

### Added

- Known values per call: `knownValues: [{ value, type }]` for `PiiShield`, `PiiMasker` and `EntityExtractor`, and in the bodies of `POST /v1/redact` and `POST /v1/mask`. Each value is found wherever it occurs as a whole word, case-insensitively, with umlauts in either spelling (`Müller` / `Mueller` / decomposed, `ß` / `ss`) and any whitespace between its words; a short value never matches inside a longer word (`Ali` not in `Alibi`). Known values win over the allowlist and, in the service, apply regardless of `types`. Overlaps with rule findings are resolved like any other (longer span first), so placeholders never nest. The values are held only for the call: never stored, learned or logged, validation errors (`TypeError`, HTTP 400) never contain them, and the detector serializes as `{ name, count }`. Limits: 500 values, 2–200 characters each. `KnownValuesDetector` is exported. Without `knownValues` nothing changes.

## [0.3.0] - 2026-11-22

### Added

- `createPiiShield(options)`: a `PiiShield` with safe defaults in one call. Vault entries live 900 s and expired ones are deleted at start and every 300 s on an unref'd timer (`purgeInterval`, errors to `onError`, by default name and code only); learned types are included in detection and stored without examples (`keepExamples: false`, so model-only types are refused); a vault key is never generated for a storage; the vault and the learned types are read once at start. The result also has `learner`, `notes` and `close()` / `Symbol.asyncDispose`. Without `vault` the mappings are kept in memory with a random per-process key (noted); `vault: false` turns the vault off.
- `postgresVault({ query, key, previousKeys?, table? })` in `/postgres` and `redisVault({ client, key, previousKeys?, prefix? })` in `/vault-redis` build the vault for `createPiiShield()`.
- `MemoryVaultStorage.purgeExpired()` deletes expired entries and returns their number.
- `pii-shield doctor [--connect] [--json] [--host <host>]` checks the service configuration from the environment with the rules of `serve` plus security recommendations (token and bind address, vault key and TTL, `sslmode` of the database URL, TLS to Redis, kept examples, external model providers) and prints findings with severity `error`, `warning`, `info` or `ok`; exit code 1 on errors. Values of secrets are never printed. `--connect` also checks that Redis and PostgreSQL answer, that the connection is encrypted, and that the tables exist, are readable and writable by the role. `checkServiceConfig(env, { connect })` and `formatFindings()` in `/server` do the same programmatically.
- Vault key rotation: `EncryptedVault` takes `previousKeys`, keys that only decrypt (tried in order after `key`); new entries are always written with `key`, in PHP's payload format. The service reads them from `PII_SERVICE_VAULT_PREVIOUS_KEYS` (comma-separated base64). Procedure in docs/server.md.
- `vaultKeyFromEnv(name = 'PII_SHIELD_VAULT_KEY', env = process.env)` and `previousVaultKeysFromEnv(name = 'PII_SHIELD_VAULT_PREVIOUS_KEYS', env)` read keys from the environment and throw a `TypeError` naming the variable, never the value, if one is missing or invalid.
- `pii-shield generate-key` prints a new vault key (base64). Examples now read the key with `vaultKeyFromEnv()` instead of generating one at run time.
- `new PiiShield({ learner })`, also for `PiiMasker` and `EntityExtractor`: adds the learned types to the default (or given) detectors, so they can no longer be left out by accident. A learner's detector is not registered twice.
- `EntityLearner` option `keepExamples: false`: learned types are stored with name, description and pattern only, after the pattern was checked against the examples. Model-only types (no pattern) are refused in this mode. `learner.dropExamples()` strips types stored before (model-only types keep theirs), `withoutExamples(type)` strips one type. Service: `PII_SERVICE_LEARNED_KEEP_EXAMPLES=false`. PHP cannot read a store that holds types without examples; the default stays `true`.

### Changed

- **Redaction results no longer serialize their original values.** `mapping` and `entities` of a `RedactionResult` / `VaultRedactionResult` are still readable properties but no longer enumerable, and `toJSON()` returns `{ redactedText, entityCount }` (plus `vaultId`). A result that reaches `JSON.stringify()` (pino, winston, Sentry, an error report) carries no personal data. Before, `JSON.stringify(result)` contained the mapping and the entities with all values. Breaking for code that relied on that: spread (`{ ...result }`), `Object.keys()`, `structuredClone()` / `postMessage()` and `toEqual()` against a literal no longer see `mapping` and `entities`; use `result.mapping` / `result.entities` explicitly. `restore()` throws a `TypeError` when it gets such a copy instead of silently restoring nothing. HTTP and MCP responses are unchanged.
- `customEntityTypeFromJSON()` and therefore all stores accept a stored type with a pattern and no examples. `verifyCustomEntityStore()` checks that a store returns such a type unchanged.
- `EntityLearner.detector()` returns the same detector instance on every call.

## [0.2.0] - 2026-11-21

### Added

- `@waswrongassembled/pii-shield/postgres`: `PostgresVaultStorage` and `PostgresCustomEntityStore` keep the vault and the learned types in PostgreSQL. They take a driver-agnostic `query(text, params)` function (a `pg` `Pool` or `PoolClient` fits) and work inside the caller's transaction. Vault ids are hashed, expiry uses the database clock, and `purgeExpired()` deletes expired rows. Learned types are stored one row per type. `postgresSchema()` returns idempotent DDL for your migrations; the library never runs DDL itself.
- `@waswrongassembled/pii-shield/testing`: `verifyVaultStorage()` and `verifyCustomEntityStore()` check a store against the contracts, with `node:assert` only, under any test runner. Every built-in store passes them.
- Service: `PII_SERVICE_VAULT_STORE=postgres`, `PII_SERVICE_LEARNED_STORE=postgres` and `PII_SERVICE_DATABASE_URL` (optional peer `pg` 8). Expired vault rows are purged at start and every `PII_SERVICE_VAULT_PURGE_INTERVAL` seconds (default 300). `pii-shield db-schema` prints the DDL. `serviceFromEnv()` takes an `onError` hook for background errors.
- docs/stores.md: the store contracts, writing your own adapter, PostgreSQL and data protection.

### Changed

- The contracts of `VaultStorage` and `CustomEntityStore` are documented in their TSDoc: expired entries read as `null`, `put()`/`save()` overwrite, removing an unknown id or name is a no-op, payloads are binary-safe, `all()` is sorted in byte order, and concurrent writes of different names are kept. `KeyValueCustomEntityStore` does not keep the last rule across processes; its TSDoc now says so.

## [0.1.1] - 2026-11-21

No changes to the library code. First release through the release workflow: staged on npm with Trusted Publishing and a provenance attestation, approved with 2FA (0.1.0 was published by hand without provenance).

### Changed

- Releases are staged with `npm stage publish` and need a 2FA approval on npmjs.com (`docs/RELEASING.md`).

## [0.1.0] - 2026-11-20

First release: a TypeScript port of [`clarifile/pii-shield`](https://github.com/massiveart/clarifile/tree/main/packages/pii-shield) (PHP), wire-compatible with it. Intended differences are listed in [docs/DEVIATIONS.md](docs/DEVIATIONS.md).

Privacy and crash bugs of the PHP package are fixed rather than reproduced: names with characters such as ř or Cyrillic letters are no longer dropped by the model detector (as in clarifile PR #95), SVNRs, tax IDs, phone numbers and IBANs written with non-ASCII digits are redacted, tool results of every agent step are redacted, a prompt containing the internal separator no longer fails, and long digit runs, crafted placeholders and learned patterns cannot block or crash redaction. See "PHP bugs fixed in the port" in [docs/DEVIATIONS.md](docs/DEVIATIONS.md).

### Added

- Validators with checksums: `isValidAtSvnr()`, `isValidIban()`, `isValidDeTaxId()`.
- Detectors for persons (salutation and letter layout), postal addresses, AT social security numbers, IBANs, tax numbers, file numbers, e-mail addresses, phone numbers, birth dates and license plates; `EntityExtractor` resolves overlaps and priorities, with an allowlist.
- `PiiShield`: reversible redaction with `⟦TYPE_N⟧` placeholders and `restore()` with tolerant placeholder parsing and reports of unknown and unused placeholders; `NullPiiShield`.
- `PiiMasker` with `TypeLabelMask` and `PartialMask` for irreversible masking.
- Vault: `redactToVault()`, `restoreFromVault()`, `forget()`; `EncryptedVault` (XChaCha20-Poly1305, byte-compatible with PHP), `InMemoryVault`, `MemoryVaultStorage`, and `RedisVaultStorage` in `@waswrongassembled/pii-shield/vault-redis` (peer `ioredis`).
- Learned entity types: `EntityLearner`, `learnPattern()`, `CustomEntityDetector`, `LearnedTypesDetector`; stores `JsonFileCustomEntityStore` (PHP's file format), `InMemoryCustomEntityStore` and `KeyValueCustomEntityStore`. Learned patterns run on a bounded backtracking matcher with PCRE semantics.
- `ModelDetector`: model-based detection with PHP's prompt and answer parsing, a required `location` and `acknowledgeExternalTransfer` for external providers; async APIs `redactAsync()`, `extractAsync()`, `maskAsync()`.
- `@waswrongassembled/pii-shield/ai-sdk` (peer `ai@^7`): `piiShieldMiddleware()` redacts every prompt and restores text, reasoning, streams, tool call inputs and structured output; `detectionModel()` adapts an AI SDK model for `ModelDetector`.
- `@waswrongassembled/pii-shield/server`: the HTTP service of the PHP package (`/v1`, `docs/openapi.yaml`) on `node:http` with PHP's request guard, `ServiceApi`, `startServer()`, `createRequestListener()`.
- `@waswrongassembled/pii-shield/mcp` (peer `@modelcontextprotocol/sdk`): the MCP tools `redact_text`, `restore_text`, `mask_text`, `learn_entity_type` and `list_entity_types` over STDIO and Streamable HTTP.
- `pii-shield` CLI: `pii-shield serve`, `pii-shield mcp [--http]`, configured with PHP's environment variables.

[Unreleased]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.6.1...HEAD
[0.6.1]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/waswrongassembled/pii-shield-js/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/waswrongassembled/pii-shield-js/releases/tag/v0.1.0
