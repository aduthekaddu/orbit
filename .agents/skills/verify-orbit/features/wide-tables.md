# Wide tables

This recipe checks wide Markdown tables, generated `Table` widgets, and figure `Data` dialogs in Chrome using the local mock provider.

## Run

1. `node .agents/skills/verify-orbit/verify.mjs launch --mock`
2. `node .agents/skills/verify-orbit/verify.mjs doctor`
3. `node .agents/skills/verify-orbit/verify.mjs browse wide-tables`
4. `node .agents/skills/verify-orbit/verify.mjs cleanup`

## `browse wide-tables`

- `[qa:table-wide]`: renders a 10-column by 15-row Markdown table in `.md-table` with 40 px rows, a sticky first column, a focusable `Table` scroll region, safe inline formatting, and zero document horizontal overflow at 1440 by 900, 375 by 812, and 667 by 375.
- Three-state numeric sorting on `Q1` cycles ascending (`−$450` first, blank last), descending (`$2,400` first, blank last), and unsorted (original order restored).
- **Copy CSV** writes RFC 4180 CSV in the active sort order and displays **Copied**. **Download CSV** downloads `table.csv` matching the copied bytes and displays **Downloaded**.
- **Expand** opens a wider dialog with all 15 rows and 10 columns, **Copy CSV**, **Download CSV**, and no nested **Expand**. Sorting inside the dialog does not alter the inline table, Escape returns focus to **Expand**, reopening starts unsorted, and reloading resets inline sort order. On 375 by 812 and 667 by 375, the Close button stays visible after scrolling to the last row.
- `[qa:huge]`: generated `Table` opens at 12 rows, copies all 221 CSV lines while collapsed, and expands all 220 rows in the dialog.
- `[qa:fig-line]`: figure **Data** dialog renders 31 rows with **Copy CSV** and **Download CSV** and zero nested **Expand** buttons.
- `[qa:table-over-expand]`, `[qa:table-over-sort]`, and `[qa:table-over-cols]`: 501 rows refuse **Expand** while keeping sorting and CSV; 1,001 rows refuse **Expand** and sorting while keeping CSV; 41 columns refuse **Expand** only; 51 columns refuse **Expand** and sorting.
- `[qa:table-stream]`: actions and sort headers stay hidden while **Stop** is active, appear after clicking **Stop** mid-stream, and appear once a full stream completes.
- Stubbing `navigator.clipboard.writeText` to reject shows **Not copied** on screen.
- Sharing `[qa:table-wide]` and opening `/s/<token>` signed out issues zero `/api/*` requests, keeps sorting, **Expand**, and **Copy CSV**, and omits **Download CSV** both inline and inside **Expand**.
