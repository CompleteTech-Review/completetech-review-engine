package ctr.enterprise.require_security_review

# Publishing a review requires an explicit boolean security approval. Other actions are
# not restricted by this example; the platform still ANDs the result with its own decision.

default allowed := false
default reasons := []

denied if {
    input.action == "review.publish"
    not (input.attributes.security_approved == true)
}

allowed if {
    not denied
}

reasons := ["review.publish requires an approved security review"] if denied

# The adapter queries this rule so the OPA result is exactly {allowed, reasons}.
decision := {"allowed": allowed, "reasons": reasons}
