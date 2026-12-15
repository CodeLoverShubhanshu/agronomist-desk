// AI Agri Automations call flow rules. The same numbers and reason lists are used in public/desk.html (CBR, OREASONS).
module.exports = {
  CB_MAX_DAYS: 4,      // 1 · lock: a callback stays with the agronomist who logged it; its date is at most 4 days ahead
  CB_SHARE: 0.4,       // 3 · daily cap: callbacks are at most 40% of the day's target (28 of 70); the rest roll to tomorrow, oldest first
  CB_MAX_IN_ROW: 2,    // 4 · expiry: asking for a callback again a 2nd time (3rd callback in a row) lets go of the lock → active funnel
  CB_EXPIRE_DAYS: 3,   // 4 · expiry: date gone: a callback not called within 3 days after its date lets go of the lock (room for cap roll-over)
  DEFAULT_TARGET: 40,  // same default as the desk (an agronomist's own call target, set on the admin desk, wins)
  // Undecided reasons and where each one sends the farmer (call outcome sheet)
  UND_FUNNEL: ['Buys from local shop', 'Already sown', 'Call cut', 'Wait for next stage', 'Already bought'],
  UND_SENIOR: ['Price feels high', 'Trust issue', 'Needs demo', 'Not sure the product will work'],
  UND_OUT: ['No reason given', 'Not interested', 'Asked not to call', 'Not a farmer'],
  // Not connected: busy → next day (try 2–3 times); not reachable → out of the flow
  NOT_REACHABLE_OUT: ['Wrong number', 'Number not in use', 'Not reachable', 'Switched off']
};
