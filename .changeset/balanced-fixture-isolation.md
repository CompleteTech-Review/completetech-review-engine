---
'@ctr/review': patch
---

Capture the Balanced smoke fixture revision and diff before the first async step and pass an independent copy to each handler so caller and handler mutations cannot leak across stages.
