package ctr.enterprise.deny_critical_risk

# A critical-risk review needs an explicit boolean risk approval before it can proceed.

default allowed := false
default reasons := []

denied if {
    input.risk == "critical"
    not (input.attributes.risk_approved == true)
}

allowed if {
    not denied
}

reasons := ["critical-risk changes require an explicit approval"] if denied

decision := {"allowed": allowed, "reasons": reasons}
