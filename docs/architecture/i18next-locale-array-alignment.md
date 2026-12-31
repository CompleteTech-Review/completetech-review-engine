# i18next locale array alignment evidence

`compareI18nextLocaleArrayAlignment` checks caller-identified ordered arrays of plain message strings at one locale and key path. It projects each position into the shared locale resource validator, which applies its supported default i18next interpolation syntax (`{{name}}` and `{{- name}}`). Diagnostics identify the locale, key path, and zero-based array index and do not include message bodies.

Array positions are significant. Missing target entries are reported only when the target inventory is complete; incomplete target inventories yield `unknown-entry`. Target positions beyond a complete source inventory are `extra-entry`; when the source inventory is incomplete they are `unknown-entry`. Placeholder additions, omissions, and escaping changes are checked separately at each shared position. Repeated entries are valid and compared independently.

Inputs are bounded to 5,000 entries per array, 100,000 characters per message, 1,000,000 aggregate characters, 32 path segments, and 20,000 diagnostics. Malformed or oversized input throws. This is offline structural evidence with a fixed `static_tool` evidence ceiling. It does not parse arbitrary message formats, infer which arrays matter, compare object ordering, judge natural language, or establish runtime or CI behavior.
