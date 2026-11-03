package ctr.enterprise.require_security_review

test_publish_without_approval_is_denied if {
    result := allowed with input as {
        "action": "review.publish",
        "attributes": {"security_approved": false},
    }
    result == false
}

test_publish_with_approval_is_allowed if {
    result := allowed with input as {
        "action": "review.publish",
        "attributes": {"security_approved": true},
    }
    result == true
}

test_publish_with_non_boolean_approval_is_denied if {
    every value in [false, "true", null, 0, "", [], {}] {
        result := allowed with input as {
            "action": "review.publish",
            "attributes": {"security_approved": value},
        }
        result == false
    }
}

test_publish_with_missing_approval_is_denied if {
    result := allowed with input as {"action": "review.publish", "attributes": {}}
    result == false
}

test_non_publish_action_is_allowed if {
    result := allowed with input as {"action": "review.admit", "attributes": {}}
    result == true
}

test_denial_reason_is_recorded if {
    got := reasons with input as {
        "action": "review.publish",
        "attributes": {"security_approved": false},
    }
    got == ["review.publish requires an approved security review"]
}

test_decision_contract_is_exact if {
    got := decision with input as {
        "action": "review.publish",
        "attributes": {"security_approved": false},
    }
    got == {
        "allowed": false,
        "reasons": ["review.publish requires an approved security review"],
    }
}
