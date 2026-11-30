# Tessra 1.3.0

[한국어 릴리스 노트](release-notes-1.3.0.ko.md)

## New features

- Import OpenAPI 3.x and Swagger 2.0 documents from `.yaml` and `.yml` files as well as JSON. Tessra supports a bounded YAML subset and reports duplicate mapping keys with their line number.
- Generate request code for **Python (requests)**, **Go (net/http)** and **PowerShell (Invoke-RestMethod)** alongside the existing targets.
- Inspect individual test assertions and failure details in Collection Runner, then export the results as JSON or Markdown.
- Rename custom workspace profiles and delete inactive custom profiles from **Tessra: Change Workspace Profile**. The default profile and the active profile are protected from deletion.
- Open PNG, JPEG, GIF and WebP responses in Preview when their content type, signature and size pass the image checks.
- Import cURL directly with **Tessra: Import cURL from Clipboard** and use PowerShell backtick line continuations.
- Write script tests using response time and size, header presence and value checks, status ranges, JSON checks, type and length checks, and numeric comparisons. `pm.time.iso()` provides an ISO timestamp.

## Improvements

- Stop interrupts in-progress file reads for binary and multipart request bodies, including Collection Runner requests.
- Request-save and response-save dialogs discard their completion replies if the profile or Webview session changed while they were open.
- Generated multipart requests discard stale Content-Type and Content-Length headers so the generated body boundary stays consistent. Code generation rejects control characters in form-field names and filenames.
- Bash cURL normalization preserves quoted backslashes and newlines while joining line continuations outside single quotes.

## Bug fixes

- Saving, renaming, deleting, duplicating and dragging collection items use their owning collection. Conflicting imported IDs or a destination removed while a dialog is open stop the operation before it can modify another item.
- Environment rename and delete stop when imported IDs cannot identify a single environment.
- Storage failures in collection and environment commands reach VS Code error notifications.
- One click on a Runner export action sends one export request.
- WebSocket disconnect releases retained fragments and closes the transport after a bounded wait for the peer.
- Malformed tab-state updates cannot overwrite saved drafts with an empty tab list.

## Security and data protection

- Ordinary HTTP responses enforce size limits as bytes arrive, including intermediate decompression output. HTTP and SSE responses accept up to five compression layers.
- YAML import bounds document bytes, nesting and node count. It rejects duplicate keys, anchors, aliases and merge keys, and does not fetch remote references.
- Secret-variable deletion persists removal of the JSON reference before deleting the keychain value. Failure recovery preserves existing references and concurrent variable edits. Interrupted replacement or deletion can leave an unreferenced key in SecretStorage, where Tessra retains it.
- Workspace backup import keeps the original five store files before replacement, including whether each file existed. Interrupted imports recover on the next profile access. If recovery itself is terminated, Tessra resumes when the original recovery data is valid and its recorded owner has exited. Older empty locks, uncertain ownership and missing recovery data trigger instructions for checking the retained files and pre-import backup. All saved originals are validated before any file is restored, and incomplete recovery data is retained for inspection. Restored scripts require explicit trust again.
- Saves validate the existing JSON file even when no read preceded the save. A damaged store remains intact and the save is rejected.
- Runner reports mask known secret values and sensitive URL fields. Preview excludes SVG, and the VSIX includes only the selected product bundles, documents and assets.

## Upgrading

Existing collections, environments, history, drafts and protected variable references remain in local storage. Workspace backups continue to use schema version 1 and exclude history and open-tab state. Backups and exports can contain plaintext values from unprotected fields.

VS Code 1.74.0 remains the minimum supported version. See the [secret-variable recovery guide](secret-variables.md), [response encoding policy](http-response-encoding.md) and [testing guide](testing.md) for the supported limits and recovery procedures.
