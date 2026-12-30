# Fusion member cards

The dashboard review preview adapts the ordered records from `splitFusionResults`
into one existing agent stage card per member. Each card keeps the member ID, its
own finding count, and its own finding locations, including repeated locations
owned by the same member. The presentation follows record order even when the
underlying member results arrived in another order.

Successful work with zero findings is labeled as a successful zero. Failed work
and a missing response have distinct visible messages; missing work is never
shown as a clean result. The preview does not derive per-member cost from shared
fusion work. Its data is synthetic and the adapter does not connect to an
executor or change production status.
