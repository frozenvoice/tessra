# Tessra 1.4.3

[한국어 릴리스 노트](release-notes-1.4.3.ko.md)

## Protected values and responses

- Collection Runner hides protected values in test names and errors, in the panel and in exported reports.
- A custom `Host` header is not sent when a redirect leads to another server. Redirect bodies follow the response size limit.
- IDs in an HTML preview no longer collide with the panel.
- Overriding a path variable that holds a protected value opens an empty field. Before, the text `[secret]` could be sent.

## Unsaved edits

- Closing a saved request asks first, even when its unsaved edits come from an earlier session. Untouched new tabs close without asking.
- A tab stays open when its save fails.
- Saving and picking a file apply to the tab that started them, even after you switch tabs.

## Requests, cURL and import

- Only the body type you send is checked for missing variables.
- Copy as cURL and generated code match the request that is sent.
- More cURL commands and OpenAPI files import correctly.
- Changing a WebSocket URL to HTTP closes the connection.

## Environments and scripts

- Scripts read and write the same value as `{{variable}}`: the last enabled variable with that name. Disabled variables stay unchanged. If a script relied on a disabled variable, enable it.
- The active environment is kept while its file cannot be read, and returns after the file is repaired.

## Request panel

- **Expand** opens every level of the JSON tree, 10,000 rows per click in very large responses.
- Each tab keeps its own split height.
- Undo works right after a body conversion, including form-data.
- Starting another collection during a run asks whether to stop the current one.

See the [changelog](../CHANGELOG.md) for the full list.
