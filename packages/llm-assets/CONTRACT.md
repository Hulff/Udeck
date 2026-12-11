# `album_intent` model output contract

This is the contract for the local model task configured by [`prompts/album_intent.json`](prompts/album_intent.json), constrained by [`schemas/album_intent.schema.json`](schemas/album_intent.schema.json) and [`grammars/album_intent.gbnf`](grammars/album_intent.gbnf). It documents the model's JSON output only, not the Python API's `IntentProposal` wrapper.

The top-level object has exactly three required properties: `intent`, `slots`, and `clarification`. Additional properties are forbidden. `slots` has exactly the nine required properties below and forbids additional properties. The `tracks` array contains objects with exactly `artist` and `title`.

## Allowed values and null rules

| Field | Type / allowed values | Null and usage rules |
| --- | --- | --- |
| `intent` | `search_track`, `search_tracks`, `download_album`, `download_latest`, `edit_selection`, `other` | Required string; never null. |
| `slots.track` | string or null | One song query, including when a song identifies an album; otherwise null. |
| `slots.album` | string or null | Album title when known; otherwise null. |
| `slots.artist` | string or null | Artist when known; otherwise null. |
| `slots.count` | integer 1–25 or null | Requested latest count or album subset count when supplied. For `download_latest`, use 5 when omitted, as in the prompt example; otherwise null when not applicable. |
| `slots.kind` | `tracks`, `release`, or null | `tracks` for recent songs; `release` for a latest release when the request establishes it; otherwise null. The model schema has no `albums` value. |
| `slots.include` | array of 1–20 integers 1–99, or null | Positions to include; otherwise null. |
| `slots.exclude` | array of 1–20 integers 1–99, or null | Positions to exclude; otherwise null. |
| `slots.range` | exactly two integers 1–99, or null | Inclusive start/end positions; otherwise null. |
| `slots.tracks` | null or array of 2–9 track objects | Each item is `{ "artist": string|null, "title": string }`; use for two or more requested songs. Unknown artist is null. Otherwise null. |
| `clarification` | string | Required, never null. Use `""` when clear. When `e`/`and` could mean one title or two songs without an explicit separator, ask one short question in the user's language (prompt limit 120 characters). |

All nine slot keys are always present. Irrelevant/unknown single-value slots are null; list slots are null when not used, rather than empty arrays. The grammar fixes the JSON property order shown in the examples and admits no additional keys. A leading `<think>...</think>` block may appear as transport-level model output; it is not part of the JSON object.

## Latest-kind API clarification is separate

The model output schema has no `clarification_type` or `clarification_options` properties. The LLM cannot author those fields. After the model/rules proposal is processed, deterministic Python resolves `download_latest` kind from explicit user words or a mode that specifically selects songs or albums. The `latest` chip alone is ambiguous. If neither the wording nor a selecting mode resolves it, Python clears any model-provided kind and the API adds its own typed clarification with exactly `Músicas` (`tracks`) and `Álbum` (`albums`), carrying the chosen artist and count. The API uses count 5 when the user did not explicitly provide a count, regardless of a model-inferred count. It creates no plan or job until the user selects an option; the UI then continues the same chat turn and still requires the Plan Card confirmation.

## Model output examples

Each example below is one compact JSON object with the required key order. There are exactly three examples for each intent.

### `search_track`

```json
{"intent":"search_track","slots":{"track":"Everlong","album":null,"artist":"Foo Fighters","count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"search_track","slots":{"track":"Numb","album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"search_track","slots":{"track":"Amor e Fé e Sol e Chuva","album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":"Isso é uma música só ou duas (Amor e Fé; Sol e Chuva)?"}
```

### `search_tracks`

```json
{"intent":"search_tracks","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":[{"artist":"Radiohead","title":"Creep"},{"artist":"Radiohead","title":"Karma Police"}]},"clarification":""}
```

```json
{"intent":"search_tracks","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":[{"artist":"Foo Fighters","title":"Everlong"},{"artist":"Nirvana","title":"Lithium"}]},"clarification":""}
```

```json
{"intent":"search_tracks","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":[{"artist":null,"title":"Numb"},{"artist":null,"title":"Encore"}]},"clarification":""}
```

### `download_album`

```json
{"intent":"download_album","slots":{"track":null,"album":"Fear of the Dark","artist":"Iron Maiden","count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"download_album","slots":{"track":"Wish You Were Here","album":null,"artist":"Pink Floyd","count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"download_album","slots":{"track":null,"album":"Unknown Pleasures","artist":null,"count":null,"kind":null,"include":[1,2,3],"exclude":[7],"range":[1,8],"tracks":null},"clarification":""}
```

### `download_latest`

```json
{"intent":"download_latest","slots":{"track":null,"album":null,"artist":"Polyphia","count":5,"kind":"tracks","include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"download_latest","slots":{"track":null,"album":null,"artist":"Iron Maiden","count":2,"kind":"release","include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"download_latest","slots":{"track":null,"album":null,"artist":"Radiohead","count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

### `edit_selection`

```json
{"intent":"edit_selection","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":[3,7],"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"edit_selection","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":[1,2,5],"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"edit_selection","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":[2,6],"tracks":null},"clarification":""}
```

### `other`

```json
{"intent":"other","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":""}
```

```json
{"intent":"other","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":"O que você quer buscar?"}
```

```json
{"intent":"other","slots":{"track":null,"album":null,"artist":null,"count":null,"kind":null,"include":null,"exclude":null,"range":null,"tracks":null},"clarification":"What music would you like to find?"}
```
