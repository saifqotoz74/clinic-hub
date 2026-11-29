# UX audit: Clinic Hub

Method. Headless Chrome at 390x844 on the sign-in and setup screen (contrast computed from rendered colours, target sizes, labels, lang, overflow, 200% zoom). Colour palette contrast computed for every text and background pair in styles.css. Code review of buttons that remove or void things. Signed-in screens were not re-run for this pass. They use the same components, so the results should hold, but that is an assumption. MIS Smart Campus got the full 18-screen run. Not tested with a screen reader or real users.

| Item | Result | Notes and fixes |
|---|---|---|
| Page language declared | Pass | html lang is en. |
| Text contrast 4.5:1 | Pass | All palette pairs (ink, muted, brand, warning, error, ok on their backgrounds) are 4.5:1 or better. 0 failing text on the sign-in screen. |
| No colour-only meaning | Pass | Status badges carry text. |
| Touch targets | Fixed | Buttons, small buttons, inputs, selects, tabs and list links were 34 to 42px. Now 44px minimum. Checkboxes 24px. |
| Visible focus | Pass | 2px outline on buttons, links and fields. |
| Form labels | Pass | 0 unlabelled fields on the sign-in screen. Forms use one label helper. |
| Status messages announced | Pass | Toast uses role status, errors use role alert. |
| 200% zoom and reflow | Pass | No horizontal scroll at 195px wide on the sign-in screen. |
| Reduced motion | Fixed | prefers-reduced-motion is respected. |
| Confirm before irreversible actions | Pass with notes | Voids ask for a reason in a dialog. Archive and cancel ask first. Disabling a user and write-offs go through a form with an explicit Save.  |
| Undo | Partial | Reversible actions have an opposite button. Voids are final by design and say so. No general undo. |
| Plain errors with a fix | Pass | Server messages say what to do. Spot checked. |
| Skip link | Not done | Added only in MIS so far. |
| Keyboard operation | Partial | Native buttons and links. Not walked end to end. |
| HEART metrics, usability rounds | Not done | Need real users and analytics. |
