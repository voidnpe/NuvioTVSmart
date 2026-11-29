# Subtitle fonts

The webOS HTML subtitle overlay selects static Android-family faces because webOS TV does not reliably apply CSS font-weight effects.

- `Roboto-Regular.ttf` and `Roboto-Bold.ttf` come from AOSP `platform/external/roboto-fonts`, tag `android-11.0.0_r39`; distributed under Apache License 2.0. See `Roboto-NOTICE.txt`.
- `NotoNaskhArabicUI-Regular.ttf` and `NotoNaskhArabicUI-Bold.ttf` come from AOSP `platform/external/noto-fonts/notonaskharabicui`, commit `a19a3af6f202af6785a4449fb807e406a548299a`; distributed under SIL Open Font License 1.1. See `NotoNaskhArabicUI-NOTICE.txt`.

# App fonts

The text fonts and Material Icons used to come from fonts.googleapis.com at every start.

- `tizen-fonts.css` (loaded on Tizen by `js/app.js`) declares the faces Google Fonts serves a Samsung TV for DM Sans, Inter and Open Sans: static TrueType instances, one per weight and style, as downloaded with the Tizen 9 user agent on 2026-11-29. Weights 100 and 200 are left out (no style asks for less than 300). Other engines still load Google's stylesheet, which serves them other files.
- `DMSans-*.ttf`: DM Sans; SIL Open Font License 1.1. See `DMSans-OFL.txt`.
- `Inter-*.ttf`: Inter; SIL Open Font License 1.1. See `Inter-OFL.txt`.
- `OpenSans-*.ttf`: Open Sans; SIL Open Font License 1.1. See `OpenSans-OFL.txt`.
- `MaterialIcons-Regular.ttf` (`css/fonts.css`, every engine): Material Icons; distributed under Apache License 2.0. See `MaterialIcons-NOTICE.txt`.
