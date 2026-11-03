package ctr.enterprise.allowlisted_providers

# Only the enterprise allowlist may be used for model calls. A missing provider is left
# to the platform decision; an explicit provider outside the list is denied.

default allowed := false
default reasons := []

allowed_providers := {"anthropic", "openai", "bedrock"}
requested_provider := input.attributes.provider

denied if {
    is_string(requested_provider)
    not allowed_providers[requested_provider]
}

allowed if {
    not denied
}

reasons := [sprintf("provider %s is not on the enterprise allowlist", [requested_provider])] if denied

decision := {"allowed": allowed, "reasons": reasons}
