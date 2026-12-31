# Triple consensus turn binding

The offline triple consensus smoke captures its selection reader, turn handler
and pull request title and diff before calling either callback. It preserves the
input object as the callbacks' method receiver. The same captured selection
reader is called once before dispatch and once after all turns settle; each read
is independently checked for three tiers and pairwise vendor and model
independence. A valid change in array order is accepted, while a changed
selection prevents the consensus gate from counting votes.

All three branches use the captured turn handler and receive copies of the
captured pull request fields. Replacing callbacks or mutating the source pull
request during dispatch does not alter the calls already bound to this smoke.
The coverage uses synthetic identities and offline callbacks. It does not
authorize production vendors, settle the production vendor selection, or prove
the production gate policy.
