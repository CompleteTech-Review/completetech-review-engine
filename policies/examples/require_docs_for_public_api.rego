package ctr.enterprise.require_docs_for_public_api

# A change under api/ must include a docs/ change or an explicit boolean docs approval.

default allowed := false
default reasons := []

public_api_change if {
    some path in input.changedPaths
    startswith(path, "api/")
}

docs_changed if {
    some path in input.changedPaths
    startswith(path, "docs/")
}

denied if {
    public_api_change
    not docs_changed
    not (input.attributes.docs_approved == true)
}

allowed if {
    not denied
}

reasons := ["public API changes require a docs update or docs approval"] if denied

decision := {"allowed": allowed, "reasons": reasons}
