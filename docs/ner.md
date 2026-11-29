# NER detector (`nerDetector`) and the GLiNER sidecar

The regex detectors find structured data (IBAN, tax numbers, file numbers) and names or addresses only with context
(salutation, postcode line). `nerDetector()` adds a **named-entity recognizer** for the rest: names without a
salutation, addresses in running text and, if asked for, organizations. The recognizer is a small service
(`ner/`, GLiNER) that runs on your own infrastructure.

```ts
import { EntityExtractor, defaultDetectors, nerDetector, PiiShield } from '@waswrongassembled/pii-shield';

const shield = new PiiShield({
  detectors: [
    ...defaultDetectors(),
    nerDetector({ url: 'http://ner:8089', token: process.env.NER_TOKEN!, threshold: 0.5, timeoutMs: 30_000 }),
  ],
});
const result = await shield.redactAsync(text); // async, like the model detector
```

The service sees the **unredacted** text: keep it on an internal network, never send it to a third party.

## Options

| Option      | Meaning                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`       | Base URL of the service; `/v1/ner` is appended. `http://` or `https://`, no credentials in the URL.                                                                                                                                                                       |
| `token`     | Bearer token (`NER_TOKEN` of the service).                                                                                                                                                                                                                                |
| `labels`    | Label sent to the service → type. Default `person` → `PERSON`, `address` → `ADDRESS`. `NER_LABELS.organization` → `OTHER` with the label `ORGANIZATION` (placeholder `⟦ORGANIZATION_1⟧`). Organization names are off by default: authorities are needed for action steps. |
| `threshold` | Minimum score, 0 to 1, default 0.5.                                                                                                                                                                                                                                       |
| `timeoutMs` | Milliseconds one `detect()` call may take in total, default 30,000.                                                                                                                                                                                                       |
| `chunkSize` | Code points per request, default 1,000, at least 100.                                                                                                                                                                                                                     |

Long texts go out in overlapping chunks (same splitting as the model detector, at most 50 chunks, four requests at a
time). Findings are mapped back to offsets in the whole text and reported once. A finding that also comes from a
regex detector is merged by the extractor: the longer span wins, on equal length the higher confidence.
`confidence` of an NER entity is the service's score.

## Fail closed

An unreachable service, a timeout, an HTTP error, a redirect or an answer that does not fit the contract is a
`DetectionError` (`DETECTION_MODEL_UNREACHABLE` or `DETECTION_INVALID_ANSWER`), never a silent empty result: a text
that was not checked must not go on. One failing chunk fails the whole call.

## No plain text in errors

Messages hold the error name or the HTTP status only; there is no `cause`, no response body, no URL and no token. A
service that echoes the request in an error response does not leak it through the library. In the Python service the
text is never logged either (README in `ner/`).

## Contract of the service

`POST /v1/ner`, `Authorization: Bearer <token>`, body `{ "text": string, "labels": string[], "threshold": number }`.
Answer `200` with a JSON list `[{ "start", "end", "label", "score" }]`: offsets in Unicode code points of `text`,
`label` one of the requested labels, `score` 0 to 1. Anything else is refused by the library. `GET /v1/health` answers
`{ "status": "ok" }` without a token.

## NER and rules overlap

The extractor keeps the longer span where two overlap. NER spans are guesses, so a rule hit of a fixed form (IBAN, tax
number, file number, phone, e-mail, licence plate, birth date, learned types) always wins over an overlapping NER span:
the hit stays whole and the NER span is cut at it, keeping the parts outside (trimmed of spaces and `,;:`; pieces under
two characters are dropped). Person and address rules compete with NER by length, as before.

## HTTP service and CLI

Set `PII_SHIELD_NER_URL` (and `PII_SHIELD_NER_TOKEN`) and the service (`pii-shield serve`, `/mcp` tools) runs the NER
detector for requests with `"detection": "model"` or `"both"`, next to a model provider if one is configured. If it is
down, such requests fail (502) instead of passing the text on.

| Variable                    | Meaning                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `PII_SHIELD_NER_URL`        | Base URL of the sidecar. Not set: no NER.                                                       |
| `PII_SHIELD_NER_TOKEN`      | Required with the URL.                                                                          |
| `PII_SHIELD_NER_LABELS`     | `person`, `address` (or `location`), `organization`, comma-separated. Default `person,address`. |
| `PII_SHIELD_NER_THRESHOLD`  | 0 to 1, default 0.5.                                                                            |
| `PII_SHIELD_NER_TIMEOUT_MS` | Default 30,000.                                                                                 |

`pii-shield doctor` checks the configuration (token present, URL valid, a warning for plain HTTP to a host name with
dots); with `--connect` it also calls `GET /v1/health` of the sidecar. Findings never contain the URL or the token.

## Measuring: `pii-shield eval --detectors ner`

The same `PII_SHIELD_NER_*` variables configure the measurement (docs/eval.md):

```sh
export PII_SHIELD_NER_URL=http://localhost:8089 PII_SHIELD_NER_TOKEN=...
pii-shield eval --gold fixtures/eval/gold.jsonl --detectors rules,ner,all --match overlap
```

- `ner` is the NER detector alone, `all` is the system with NER (rules, NER, known values, overlap resolution). Once the
  URL is set, the default `all` includes NER; without a URL `all` is the system without it.
- `--detectors ner` without `PII_SHIELD_NER_URL` is an error (exit 2) that names the variables. A URL without token or
  an invalid value is a configuration error (exit 2).
- Fail closed: if the service is unreachable, times out, answers with an HTTP error or outside the contract, the run
  ends with exit 2 and **no report**, so a failing service cannot pass for low recall. The message contains neither the
  URL, the token nor text of the gold file.
- Only the labels of `PII_SHIELD_NER_LABELS` are asked for (default `person,address`): without `organization`, the
  recall for organizations stays 0 by design. Each gold letter is one request (long ones in chunks), so a run of the
  42-letter set makes at least 42 requests.
- The model is not downloaded or run by the tests: they use `test/support/ner-server.ts`.
