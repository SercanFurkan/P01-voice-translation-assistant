/** Base print stylesheet. Font faces are passed in separately (see `renderExportHtml`). */
export const BASE_CSS = `
@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "Noto Sans", "Noto Naskh Arabic", sans-serif; font-size: 10.5pt; line-height: 1.5; color: #1a1a1a; }
[lang="ar"] { font-family: "Noto Naskh Arabic", "Noto Sans", serif; }
h1 { font-size: 20pt; margin: 0 0 4pt; }
h2 { font-size: 14pt; margin: 18pt 0 6pt; border-bottom: 1px solid #ccc; padding-bottom: 2pt; }
h3 { font-size: 11.5pt; margin: 12pt 0 4pt; }
.meta { color: #555; font-size: 9pt; margin: 0 0 10pt; }
.draft { color: #8a4b00; font-weight: 700; }
ul { margin: 0 0 6pt; padding-inline-start: 18pt; }
table { border-collapse: collapse; width: 100%; margin: 4pt 0 8pt; }
th, td { border: 1px solid #bbb; padding: 3pt 6pt; vertical-align: top; text-align: start; }
th { background: #f0f0f0; }
.time { color: #666; font-size: 8.5pt; white-space: nowrap; }
.none { color: #777; font-style: italic; }
.entry { margin: 0 0 7pt; break-inside: avoid; }
.marker { font-weight: 700; }
.speaker { font-weight: 700; }
.translation { color: #333; margin-inline-start: 14pt; border-inline-start: 2px solid #ccc; padding-inline-start: 6pt; }
`;
