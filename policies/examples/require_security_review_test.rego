package ctr.enterprise.require_security_review

test_publish_without_approval_is_denied if {
    not allowed with input as {
        "action": "review.publish",
        "attributes": {"security_approved": false},
    }
}

test_publish_with_approval_is_allowed if {
    allowed with input as {
        "action": "review.publish",
        "attributes": {"security_approved": true},
    }
}

test_non_publish_action_is_allowed if {
    allowed with input as {"action": "review.admit", "attributes": {}}
}

test_denial_reason_is_recorded if {
    reasons with input as {
        "action": "review.publish",
        "attributes": {"security_approved": false},
    } == ["review.publish requires an approved security review"]
}
