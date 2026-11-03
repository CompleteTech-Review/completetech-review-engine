package ctr.enterprise.require_docs_for_public_api

test_public_api_without_docs_is_denied if {
    not allowed with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": false},
    }
}

test_public_api_with_docs_is_allowed if {
    allowed with input as {
        "changedPaths": ["api/v1/reviews.ts", "docs/api/reviews.md"],
        "attributes": {},
    }
}

test_public_api_with_docs_approval_is_allowed if {
    allowed with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": true},
    }
}

test_non_public_api_change_is_not_restricted if {
    allowed with input as {
        "changedPaths": ["src/reviews.ts"],
        "attributes": {},
    }
}

test_docs_reason_is_recorded if {
    reasons with input as {
        "changedPaths": ["api/v1/reviews.ts"],
        "attributes": {"docs_approved": false},
    } == ["public API changes require a docs update or docs approval"]
}
