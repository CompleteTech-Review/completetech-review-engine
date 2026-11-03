package ctr.enterprise.deny_critical_risk

test_critical_risk_without_approval_is_denied if {
    not allowed with input as {
        "risk": "critical",
        "attributes": {"risk_approved": false},
    }
}

test_critical_risk_with_approval_is_allowed if {
    allowed with input as {
        "risk": "critical",
        "attributes": {"risk_approved": true},
    }
}

test_non_critical_risk_is_allowed if {
    allowed with input as {"risk": "high", "attributes": {}}
}

test_critical_risk_reason_is_recorded if {
    reasons with input as {
        "risk": "critical",
        "attributes": {"risk_approved": false},
    } == ["critical-risk changes require an explicit approval"]
}
