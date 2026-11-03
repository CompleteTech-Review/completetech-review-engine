package ctr.enterprise.allowlisted_providers

test_allowlisted_provider_is_allowed if {
    allowed with input as {"attributes": {"provider": "anthropic"}}
}

test_unknown_provider_is_denied if {
    not allowed with input as {"attributes": {"provider": "acme-inference"}}
}

test_provider_reason_is_recorded if {
    reasons with input as {"attributes": {"provider": "acme-inference"}} == [
        "provider acme-inference is not on the enterprise allowlist",
    ]
}

test_missing_provider_is_left_to_platform_policy if {
    allowed with input as {"attributes": {}}
}
