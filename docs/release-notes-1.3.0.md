# Tessra 1.3.0

[한국어 릴리스 노트](release-notes-1.3.0.ko.md)

## New features

- The request panel has a new design. The request method sets the color from its tab to the URL row, and the response summary shows the result in its own color. It follows VS Code light, dark and high contrast themes.
- Open request tabs appear in a list on the left by default. Use the layout button at the end of the list or the `tessra.requestTabLayout` setting to show them on top. Panels narrower than 680 px show them on top automatically.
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
- OpenAPI import builds example bodies and form fields from nested `$ref`, `allOf`, `oneOf` and `anyOf` schemas, including OpenAPI 3.1 type lists. Schemas that refer to themselves stop at the repeated reference.
- Bash cURL normalization preserves quoted backslashes and newlines while joining line continuations outside single quotes.

## Bug fixes

- Saving, renaming, deleting, duplicating and dragging collection items use their owning collection. Conflicting imported IDs or a destination removed while a dialog is open stop the operation before it can modify another item.
- When imported environments share an ID, rename and delete change only the environment selected in the tree. They stop if that environment changed elsewhere.
- Storage failures in collection and environment commands reach VS Code error notifications.
- One click on a Runner export action sends one export request.
- WebSocket disconnect releases retained fragments and closes the transport after a bounded wait for the peer.
- Malformed tab-state updates cannot overwrite saved drafts with an empty tab list.
- Script trust is confirmed in a dialog inside the panel. Previously the confirmation could not open, so requests with untrusted scripts could not be sent.
- Choosing **Save** while closing a tab without a URL saves its headers and body. The tab stays open if the save is cancelled or fails.
- Focus and typed text stay in place while requests start or stop and while responses, WebSocket messages and environment saves arrive. Refreshing the environment editor no longer saves older values or values from another environment.
- Editing the URL and Params together keeps disabled parameters, duplicate keys and the original encoding, including values that are not UTF-8. Headers that share a name are all sent, as are URL credentials and `GET`, `DELETE` and `OPTIONS` bodies.
- Collection Runner judges a request that has tests by its test results, so tests that expect a 4xx or 5xx response can pass.
- A failed WebSocket message send no longer marks an open connection as failed.
- The JSON tree, formatting and compare keep every digit of large integers. Formatting time for large XML responses is proportional to their size.
- Postman import preserves request scripts, inherited authentication, the v2.0 authentication format, `{{variables}}` in URLs and the original query. It reports authentication it cannot represent and scripts attached to collections or folders.
- cURL import handles `--json`, Bash `$'…'`, backslashes inside double quotes, empty arguments and URLs without a scheme. Copy as cURL sends a body that starts with `@` as text instead of a file name. Generated Java supports form data with several files and `PATCH`; generated PowerShell escapes smart quotes.
- Importing the same collection twice creates copies that can be edited separately. For collections whose IDs were already duplicated, delete removes only the item selected in the tree.
- Saving a request that changed in another window using the same profile asks before overwriting, and the other window's open tabs are kept. Older collection or environment data cannot replace a newer file.
- Editing the same variables in two windows keeps the changes from both. If both windows change the same variable, the saved version stays and a message names the variable. Saving default headers that changed in another window asks before overwriting.
- On Windows, history, collections and environments are saved even while antivirus software or another window is reading the file. If the file stays blocked, a message says so. A response stays on screen even when it cannot be saved to history. Windows that save history at the same time take turns, so no entry is silently dropped.
- Keyboard focus stays where you put it when a stream finishes or when the environment and default header editors open.
- Importing `.env` files keeps changes and secret protection saved while the confirmation is open.
- Renaming the active profile keeps open drafts in the renamed profile. Other windows that use the profile switch to the new name instead of creating an empty profile under the old one.
- The history limit counts only entries that are not pinned, and the `pinned:no` filter shows entries that were never pinned.
- Commands that need a tree item are hidden from the Command Palette. Running one from a shortcut explains that an item must be selected.

- Selecting a request tab no longer scrolls the tab list back to the beginning, and the active tab stays reachable when many tabs are open.
- Closing the tabs to the right follows the order shown on screen when some tabs are pinned.

## Security and data protection

- Ordinary HTTP responses enforce size limits as bytes arrive, including intermediate decompression output. HTTP and SSE responses accept up to five compression layers.
- YAML import bounds document bytes, nesting and node count. It rejects duplicate keys, anchors, aliases and merge keys, and does not fetch remote references.
- `tessra.allowInsecureCertificates` can be enabled in user settings only. If you enabled it in workspace settings, move it to user settings. The request status strip shows a warning while it is on.
- HTML Preview removes `class` and `data-*` attributes from responses.
- Secret-variable deletion persists removal of the JSON reference before deleting the keychain value. Failure recovery preserves existing references and concurrent variable edits. Interrupted replacement or deletion can leave an unreferenced key in SecretStorage, where Tessra retains it.
- Workspace backup import stops if the profile changes while its dialogs are open. It keeps the original five store files before replacement, including whether each file existed. Interrupted imports recover on the next profile access. If recovery itself is terminated, Tessra resumes when the original recovery data is valid and its recorded owner has exited. Older empty locks, uncertain ownership and missing recovery data trigger instructions for checking the retained files and pre-import backup. All saved originals are validated before any file is restored, and incomplete recovery data is retained for inspection. Restored scripts require explicit trust again.
- Saves validate the existing JSON file even when no read preceded the save. A damaged store remains intact and the save is rejected.
- Runner reports mask known secret values and sensitive URL fields. Preview excludes SVG, and the VSIX includes only the selected product bundles, documents and assets.

## Upgrading

The `default`, `minimal-cool`, `product` and `bold-color` request panel themes, the `tessra.requestPanelTheme` setting and **Tessra: Change Request Panel Theme** have been removed. Everyone sees the new design after updating, whichever theme was selected. Tessra ignores a saved theme value and does not edit your settings files, so you can delete it when convenient. Keyboard shortcuts bound to the removed command no longer do anything.

Existing collections, environments, history, drafts and protected variable references remain in local storage. Workspace backups continue to use schema version 1 and exclude history and open-tab state. Backups and exports can contain plaintext values from unprotected fields.

VS Code 1.74.0 remains the minimum supported version. See the [secret-variable recovery guide](secret-variables.md), [response encoding policy](http-response-encoding.md) and [testing guide](testing.md) for the supported limits and recovery procedures.
