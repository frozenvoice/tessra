# Tessra 1.4.0

[한국어 릴리스 노트](release-notes-1.4.0.ko.md)

## New features

- The request panel has a new design. The request method sets the color from its tab to the URL row, and the response summary shows the result in its own color. It follows VS Code light, dark and high contrast themes.
- Open request tabs appear in a list on the left by default. Use the layout button at the end of the list or the `tessra.requestTabLayout` setting to show them on top. Panels narrower than 680 px show them on top automatically.

## Improvements

- OpenAPI import builds example bodies and form fields from nested `$ref`, `allOf`, `oneOf` and `anyOf` schemas, including OpenAPI 3.1 type lists. Schemas that refer to themselves stop at the repeated reference.

## Bug fixes

- When imported environments share an ID, rename and delete change only the environment selected in the tree. They stop if that environment changed elsewhere.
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

- `tessra.allowInsecureCertificates` can be enabled in user settings only. If you enabled it in workspace settings, move it to user settings. The request status strip shows a warning while it is on.
- HTML Preview removes `class` and `data-*` attributes from responses.
- Workspace backup import stops if the profile changes while its dialogs are open.

## Upgrading

The `default`, `minimal-cool`, `product` and `bold-color` request panel themes, the `tessra.requestPanelTheme` setting and **Tessra: Change Request Panel Theme** have been removed. Everyone sees the new design after updating, whichever theme was selected. Tessra ignores a saved theme value and does not edit your settings files, so you can delete it when convenient. Keyboard shortcuts bound to the removed command no longer do anything.

Existing collections, environments, history, drafts and protected variable references remain in local storage. Workspace backups continue to use schema version 1 and exclude history and open-tab state.

VS Code 1.74.0 remains the minimum supported version.
