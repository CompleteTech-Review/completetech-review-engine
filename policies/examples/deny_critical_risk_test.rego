package ctr.enterprise.deny_critical_risk

test_critical_risk_without_approval_is_denied if {
    result := allowed with input as {
        "risk": "critical",
        "attributes": {"risk_approved": false},
    }
    result == false
}

test_critical_risk_with_approval_is_allowed if {
    result := allowed with input as {
        "risk": "critical",
        "attributes": {"risk_approved": true},
    }
    result == true
}

test_critical_risk_with_non_boolean_approval_is_denied if {
    every value in [false, "true", null, 0, "", [], {}] {
        result := allowed with input as {
            "risk": "critical",
            "attributes": {"risk_approved": value},
        }
        result == false
    }
}

test_non_critical_risk_is_allowed if {
    result := allowed with input as {"risk": "high", "attributes": {}}
    result == true
}

test_critical_risk_reason_is_recorded if {
    got := reasons with input as {
        "risk": "critical",
        "attributes": {"risk_approved": false},
    }
    got == ["critical-risk changes require an explicit approval"]
}

test_decision_contract_is_exact if {
    got := decision with input as {
        "risk": "critical",
        "attributes": {"risk_approved": false},
    }
    got == {
        "allowed": false,
        "reasons": ["critical-risk changes require an explicit approval"],
    }
}
