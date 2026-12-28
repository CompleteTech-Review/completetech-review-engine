# Marketplace trial preview

`/dashboard-preview/trial` is a read-only display of fictional snapshots. It has
no session, API, live clock, account action or connection to GitHub. Each example
supplies explicit UTC start, expiration and current instants. The four examples
show an active trial, an expired trial at its boundary, a cancellation and a
conversion. They are not evidence of a real account's status.

The display accepts canonical UTC instants with milliseconds and requires exactly
14 elapsed days from start to expiration and a current instant no earlier than
the start. Invalid snapshots display an unavailable message. The active interval
is half-open: at expiration an active snapshot displays expired. Remaining days
are rounded up, so any positive partial day counts as one; the expiration instant
is displayed in UTC. Supplied cancelled and converted statuses take precedence
over the countdown. The active example warns of possible conversion, without
claiming that a conversion occurred.

Eligibility, one trial per customer per product, actual conversion terms and
prices, entitlement changes, cancellation, deletion and Marketplace integration
are outside this preview. The owner and integration work must establish and verify
those behaviors against GitHub's rules before this can represent real customers.
