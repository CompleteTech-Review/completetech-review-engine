# Planner session opening and quote

`renderPlannerOpeningQuote` composes the existing session-opening and planning-quote
renderers into one offline comment. The caller supplies planned interview duration
explicitly; the session's round limit is displayed as its own session fact and does
not affect the quote. ADR 0006's whole-minute bands are calculated once, and that
same unit count is passed to `decidePlanningUnitAccounting` with the session's exact
tenant, repository and session key to produce the base reservation intent. Repeating
the call for the same scope and duration yields the same intent key. A different
session scope yields a different key.

An authorized caller should display the returned comment to the customer before
starting the session, after confirming that the caller may start that session and
show its supplied answers and specialist engagements. The quote is a disclosure and
the intent is an offline decision value; neither posts to GitHub nor writes a ledger
or selects a price. The caller remains responsible for authorization, delivery,
durable idempotency and any reservation operation. Existing standalone renderers
remain available for callers that need only one section.

The quote covers specialist rounds, one verifier pass and one approved write as
specified by ADR 0006. A rewrite after a new draft version adds one planning unit;
unused units are not charged. This helper does not perform those later accounting
steps or establish that a session was actually started.
