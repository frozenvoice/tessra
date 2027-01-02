# Tessra 1.4.2

[한국어 릴리스 노트](release-notes-1.4.2.ko.md)

## Long environment and default header lists

- The URL row, Send and the request editor stay on screen while a long list is open. Only the rows scroll, and the close and add buttons stay visible.
- Both lists can be open at once without hiding the request editor.
- With no request tab open, the lists appear above the start screen.

## Request panel layout

- In narrow panels the URL uses the whole first line and Send sits below it.
- In the vertical tab list, the button that switches to horizontal tabs shows its label.
- A path variable shows its source and Override button next to the value. A value that does not fit ends in `…`, and hovering shows all of it.
- On light themes, the Tessra mark is visible in the `No environment` warning.

## Java code and history

- Generated Java code for file and binary uploads compiles on Java 8. `PATCH` and `GET` with a body still need Java 11 or later.
- On macOS and Linux, a save keeps another window's history lock when the system clock moves back.
