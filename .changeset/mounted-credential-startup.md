---
'@ctr/model-registry': patch
---

Avoid initializing the model runtime when importing the mounted credential resolver,
while preserving the existing runtime error constructor and public exports.
