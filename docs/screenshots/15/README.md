# Past meetings screens (#15)

Headless Chromium, demo mode (fake data), made by `frontend/scripts/shoot-meetings.mjs <outDir>`
(it writes `<screen>-<width>-light.png` and `<screen>-<width>-darkpref.png`, widths 390 and 1440).
The app has only the light "Ember Light" theme. Every `darkpref` shot (emulated `prefers-color-scheme: dark`)
was byte-identical to its light shot (md5 checked), so only the light files are kept.
