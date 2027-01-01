---
'@ctr/evidence': patch
---

Add an internal offline PlatformScout check (`checkBrowserOperationFlagConflicts`) that detects incompatible explicit browser flag requirements within a single compound operation conjunction on the same target and table revision, distinguishing missing evidence from demonstrated conflicts without parsing opaque caniuse flags.
