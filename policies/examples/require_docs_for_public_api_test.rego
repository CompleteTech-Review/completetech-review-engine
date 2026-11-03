package ctr.enterprise.require_docs_for_public_api

test_public_api_without_docs_is_denied if {
    result := allowed with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": false},
    }
    result == false
}

test_public_api_with_docs_is_allowed if {
    result := allowed with input as {
        "changedPaths": ["api/v1/reviews.ts", "docs/api/reviews.md"],
        "attributes": {},
    }
    result == true
}

test_public_api_with_docs_approval_is_allowed if {
    result := allowed with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": true},
    }
    result == true
}

test_public_api_with_non_boolean_docs_approval_is_denied if {
    every value in [false, "true", null, 0, "", [], {}] {
        result := allowed with input as {
            "changedPaths": ["api/v1/reviews.ts"],
            "attributes": {"docs_approved": value},
        }
        result == false
    }
}

test_public_api_with_missing_docs_approval_is_denied if {
    result := allowed with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {},
    }
    result == false
}

test_non_public_api_change_is_not_restricted if {
    result := allowed with input as {
        "changedPaths": ["src/reviews.ts"],
        "attributes": {},
    }
    result == true
}

test_docs_reason_is_recorded if {
    got := reasons with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": false},
    }
    got == ["public API changes require a docs update or docs approval"]
}

test_decision_contract_is_exact if {
    got := decision with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": false},
    }
    got == {
        "allowed": false,
        "reasons": ["public API changes require a docs update or docs approval"],
    }
}
