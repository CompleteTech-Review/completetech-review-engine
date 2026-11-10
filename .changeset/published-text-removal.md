---
'@ctr/core': patch
'@ctr/review': patch
---

Remove untrusted links, images and HTML (including unfinished attribute-bearing inline constructs and malformed block tags), normalize decoded controls, neutralize GitHub math and email autolinks, and preserve safe prose, code and labels in published text where possible.
