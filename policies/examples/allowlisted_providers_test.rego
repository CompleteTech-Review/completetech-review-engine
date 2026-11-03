package ctr.enterprise.allowlisted_providers

test_allowlisted_provider_is_allowed if {
    result := allowed with input as {"attributes": {"provider": "anthropic"}}
    result == true
}

test_unknown_provider_is_denied if {
    result := allowed with input as {"attributes": {"provider": "acme-inference"}}
    result == false
}

test_provider_reason_is_recorded if {
    got := reasons with input as {"attributes": {"provider": "acme-inference"}}
    got == ["provider acme-inference is not on the enterprise allowlist"]
}

test_missing_provider_is_left_to_platform_policy if {
    result := allowed with input as {"attributes": {}}
    result == true
}

test_decision_contract_is_exact if {
    got := decision with input as {"attributes": {"provider": "acme-inference"}}
    got == {
        "allowed": false,
        "reasons": ["provider acme-inference is not on the enterprise allowlist"],
    }
}
