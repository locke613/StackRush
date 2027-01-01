'use strict';

// Complete handler bodies for the four Spanner ledger routes. The retry covers
// the whole transaction, including receipt lookup, and never retries a lost ACK.
function ledgerVariants(id) {
  const read = 'SELECT balance FROM Accounts WHERE id = ?';
  const receipt = 'SELECT * FROM Receipts WHERE request_id = ?';
  const debit = 'UPDATE Accounts SET balance = balance - ? WHERE id = ?';
  const credit = 'UPDATE Accounts SET balance = balance + ? WHERE id = ?';
  const insert = 'INSERT INTO Receipts VALUES (?,?,?,?)';
  const total = 'SELECT SUM(balance) AS total FROM Accounts';
  if (id === 2 || id === 3) {
    const stale = id === 3 ? ', req.get("staleMs")' : '';
    return {
      python: `row = spanner.query("${read}", [req.get("id")]${stale})
return row if row is not None else notFound()`,
      java: `var row = spanner.query("${read}", List.of(req.get("id"))${stale});
return row != null ? row : notFound();`,
    };
  }
  if (id === 4)
    return {
      python: `return spanner.query("${total}")`,
      java: `return spanner.query("${total}");`,
    };
  if (id !== 1) return {};
  return {
    python: `sender = req.get("from")
recipient = req.get("to")
amount = req.get("amount")
request_id = req.get("requestId")

for value in (sender, recipient, amount):
    if type(value) is not int or abs(value) > 9007199254740991:
        return reply(400, "Invalid transfer")
if sender == recipient or amount <= 0:
    return reply(400, "Invalid transfer")
if request_id is not None and (not isinstance(request_id, str) or not request_id):
    return reply(400, "Invalid transfer")

for attempt in range(2):
    try:
        spanner.begin()
        if request_id:
            old = spanner.query("${receipt}", [request_id])
            if old:
                spanner.rollback()
                if (old["sender"] != sender or old["recipient"] != recipient
                        or old["amount"] != amount):
                    return reply(409, "Request ID reused")
                return {"alreadyApplied": True}

        debit = spanner.query("${read}", [sender])
        credit = spanner.query("${read}", [recipient])
        if not debit or not credit or debit["balance"] < amount:
            spanner.rollback()
            return reply(409, "Transfer rejected")

        spanner.run("${debit}", [amount, sender])
        spanner.run("${credit}", [amount, recipient])
        if request_id:
            spanner.run("${insert}",
                        [sender, recipient, amount, request_id])
        return spanner.commit()
    except RuntimeError as error:
        if attempt > 0 or "ABORTED" not in str(error):
            raise error
        sleep(5)`,
    java: `for (var field : List.of("from", "to", "amount")) {
    var value = req.get(field);
    if (!(value instanceof Number))
        return reply(400, "Invalid transfer");
    var number = (Number) value;
    if (number.doubleValue() != number.longValue() || Math.abs(number.doubleValue()) > 9007199254740991L)
        return reply(400, "Invalid transfer");
}
long sender = ((Number) req.get("from")).longValue();
long recipient = ((Number) req.get("to")).longValue();
long amount = ((Number) req.get("amount")).longValue();
var requestId = req.get("requestId");
if (sender == recipient || amount <= 0 ||
    (requestId != null && (!(requestId instanceof String) || ((String) requestId).isEmpty())))
    return reply(400, "Invalid transfer");

for (int attempt = 0; ; attempt++) {
    try {
        spanner.begin();
        if (requestId != null) {
            var old = spanner.query("${receipt}", List.of(requestId));
            if (old != null) {
                spanner.rollback();
                if (((Number) old.get("sender")).longValue() != sender ||
                    ((Number) old.get("recipient")).longValue() != recipient ||
                    ((Number) old.get("amount")).longValue() != amount)
                    return reply(409, "Request ID reused");
                return Map.of("alreadyApplied", true);
            }
        }

        var debit = spanner.query("${read}", List.of(sender));
        var credit = spanner.query("${read}", List.of(recipient));
        if (debit == null || credit == null || ((Number) debit.get("balance")).longValue() < amount) {
            spanner.rollback();
            return reply(409, "Transfer rejected");
        }

        spanner.run("${debit}", List.of(amount, sender));
        spanner.run("${credit}", List.of(amount, recipient));
        if (requestId != null)
            spanner.run("${insert}",
                        List.of(sender, recipient, amount, requestId));
        return spanner.commit();
    } catch (Exception error) {
        if (attempt > 0 || !error.getMessage().contains("ABORTED")) throw error;
        sleep(5);
    }
}`,
  };
}
if (typeof module !== 'undefined') module.exports = ledgerVariants;
