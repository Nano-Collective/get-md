---
"@nanocollective/get-md": patch
---

Remove the `cheerio` dependency in favor of direct `htmlparser2`/`css-select`/`domutils` and `happy-dom` parsing, dropping the advisory-affected `domutils` 3 and `parse5` 7 transitive dependencies from installs.
