---
'@ctr/review': patch
---

Reuse the publication sanitizer's maximum for the composed review body, expose
`assertReviewBodyWithinLimit` for the live publisher, cover the exact 65,535/65,536
code-point boundary including non-BMP characters, and report an oversized body as a
clean CLI failure.
