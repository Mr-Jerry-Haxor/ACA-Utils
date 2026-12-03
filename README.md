# ACA-utils

A single-source WebExtension with two independent in-page dashboards:

- IT Compliance Scorecard supported-application compliance analytics.
- ESATS supported-MO application, retirement, deletion, and lifecycle analytics with daily IndexedDB synchronization.

ESATS captures `localStorage.esatsToken` from the signed-in ESATS website and saves it as `esatsToken` in extension local storage (`storage.local`). The plugin dashboard reads the saved token and fetches gateway data directly with `Authorization: Bearer <token>`, even when the ESATS tab is closed. After installing or reloading the extension, open or refresh ESATS once to capture the token; reopen ESATS to renew it when it expires. Token renewal and logout are mirrored from the ESATS page. The `storage` permission keeps this session copy across extension and browser restarts.

The build emits Chromium/Edge and Firefox variants under `dist/`.

## Build and verify

```powershell
npm run check
```

Load `dist/chromium` as an unpacked extension in Chrome or Edge. Load `dist/firefox` temporarily in Firefox, or use the packaged `.xpi` for signing/distribution workflows.

Research inputs are used during development only and are never copied into `dist/`.


## GSEP workbook refresh and history

The main worksheet shows active tickets only. The page-size selector limits visible rows and the footer shows the displayed range; worksheet row numbers remain stable for formulas. A full refresh replaces fetched standard fields (including prefixed fields), preserves user-added columns, and removes tickets absent from the completed active list. Interrupted or inconsistent pagination keeps unseen rows until a complete refresh can reconcile them.

Closed-ticket history is off by default and old inactive-list data is deleted from IndexedDB. Enable **Keep closed-ticket history** to load closed tickets into a separately paginated, read-only table below the active worksheet. Its default fetch covers the previous three calendar months plus the current month; **All closed tickets** loads older records on request. Custom-column values follow tickets confirmed in the closed list. Turning the option off deletes saved history. History is separate from active-ticket filters, chart totals, and exports; the shared search applies to both tables.


Column settings provides a position selector and up/down buttons for each field, plus Reset column order. Display order, hidden fields, frozen columns, formats, and read-only overrides are saved with the workbook. Short description is frozen by default; fetched columns default to read only and user-added columns default to editable. You can freeze multiple columns and unlock individual fetched columns. Refresh still replaces fetched standard values; only custom-column edits are retained. Reordering preserves formula column letters, filters, and sort fields.


Resize workbook columns by dragging the right edge of a table header. Widths save automatically in the background and follow the field across reordering, refreshes, and reloads. A focused resize handle also supports Left/Right arrows (Shift for larger steps) and Home/End. Hover over overflowing cells, or focus an overflowing text cell, to read its complete value.
