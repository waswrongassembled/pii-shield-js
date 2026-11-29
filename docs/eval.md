# Measuring detection: `pii-shield eval`

Recall and precision per type and per recognizer, from a gold file. The output is **numbers only**: counts, rates, ids,
types and offsets, never text from the gold file, also not for missed spans.

```sh
pii-shield eval --gold fixtures/eval/gold.jsonl                 # table
pii-shield eval --gold gold.jsonl --json > run.json             # for comparing two runs
pii-shield eval --gold gold.jsonl --baseline run.json           # exit 1 if a recall fell
pii-shield eval --gold gold.jsonl --fail-below 0.95 --misses    # exit 1 below 95 %, list missed spans (id, type, offsets)
```

## Gold format

One JSON object per line:

```json
{
  "id": "steuer-01",
  "text": "...",
  "spans": [{ "start": 12, "end": 27, "type": "PERSON" }],
  "knownValues": [{ "value": "...", "type": "PERSON" }]
}
```

- `start` and `end` are UTF-16 indices into `text` (`text.slice(start, end)`), `end` exclusive.
- `id`: 1-64 characters of `A-Z a-z 0-9 _ . : -`; ids and types end up in the report, so they cannot be free text.
- `type`: upper case, e.g. `PERSON`, `ADDRESS`, `IBAN`, `TAX_NUMBER`, `FILE_NUMBER`, `CUSTOMER_NUMBER` (also `ID_NUMBER`),
  `ORGANIZATION` (also `ORG`, `AUTHORITY`, `COMPANY`). Anything else counts as `other`.
- `knownValues` (optional) are what a caller would pass per call; only the `known` and `all` recognizers see them.
- A broken file gives exit code 2 and a message with the line number and the rule, never a quote.

## Types and recognizers

Types in the report: `person`, `address`, `iban`, `tax_number`, `file_number`, `customer_number`, `organization`, `other`.
A span counts for its type: a detected `FILE_NUMBER` is no hit for a gold `CUSTOMER_NUMBER` (the rules detect
`Kundennummer: ...` as a file number, so the report shows that as a missed customer number plus a false alarm).

`--detectors` (default `rules,known,all`):

| Name    | What runs                                                                                       |
| ------- | ----------------------------------------------------------------------------------------------- |
| `rules` | the default regex and checksum detectors                                                        |
| `known` | only the `knownValues` of each gold line                                                        |
| `ner`   | the NER detector alone (needs `PII_SHIELD_NER_URL` and `_TOKEN`, see docs/ner.md; else exit 2)  |
| `all`   | the system as it runs: rules, known values, overlap resolution and propagation (and NER if set) |

## Columns

`support` = gold spans, `found` = true positives, `missed` = gold spans not found, `false` = detected spans that match no
gold span, `partial` = gold spans a detected span of the same type overlaps without being identical, `recall%` = found / support,
`precision%` = found / (found + false). Plus the run time per 1,000 characters (wall clock, not stable between machines).

`--match exact` (default): a gold span is found only with identical start and end; a partial overlap is a miss and is also
counted in `partial`. `--match overlap`: any shared character of the same type is a hit, `partial` still says how many of
them were not identical.

## Gates

- `--fail-below <0-1>`: exit code 1 if the recall of the whole system (`all`, otherwise the last recognizer chosen) is below
  the value, in total or for any type with gold spans.
- `--baseline <report.json>` (with `--max-drop <0-1>`, default 0): exit code 1 if a recall of that recognizer is lower than in
  the earlier `--json` report by more than the allowed drop.
- Exit code 2: wrong flags or an unreadable or invalid gold file.

## Data

`fixtures/eval/gold.jsonl` is synthetic: 42 German letters (tax office, school, fine, insurance, bank, Austrian authorities),
invented names, addresses, numbers (valid IBAN and social security number checksums) and organizations. The real,
hand-marked test set never goes into the repo, CI or a cloud service; run the tool on it where it lives. The tests need
only the synthetic set.
