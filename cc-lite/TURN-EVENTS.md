# CC Lite: turn events (protocol 7)

This is separate from AST Command Center. It does not change the main CC
rules, observe an unassigned conversation, or send follow-up messages by itself.

- The send spins up or reuses one exact inactive tab. It declines active,
  ambiguous or busy targets and never replaces an existing draft.
- The click, observed delivery, observed turn completion and tab closure
  are separate. A pending observation on one target does not keep the send
  queue busy. No retry after an uncertain click. Existing user tabs stay open.
- The observer checks only the specific sent turn and looks for stable
  response controls, not a particular assistant reply. If it cannot prove the
  turn ended, the tab stays open. If the user activates a watched tab it
  is no longer eligible for automatic closure.
- The local event queue persists the job ID, event kind and time, without
  message text. No external webhook or automatic Dot wake is configured.

Local CLI: python bridge.py --state <state> events --after <cursor> --wait 30
Events: DELIVERED, TURN_FINISHED, TAB_CLOSED, TAB_LEFT_OPEN,
OBSERVATION_SUPERSEDED, OBSERVATION_EXPIRED. TURN_FINISHED only means the
response ended, not that an external build/test stopped or the agent is READY.

Verification: test_turn_events.py (native queue), test_turn_worker.cjs
(concurrent watchers and readiness), test_turn_chromium.cjs (isolated real
Chrome with a local test page), test_bridge.cjs (legacy framed native host).
The previous live run delivered to both dedicated test chats, but did not
produce completion events. The updated detector requires the extension to be
reloaded and explicitly armed before live acceptance.

## Independent history receipt
A trusted caller can provide the latest matching user/assistant pair from an
authorized conversation-history reader to history-receipt JOB_ID on stdin.
The target, unique message links, exact outgoing SHA-256, timestamps and sent
job must match. Only IDs, state and time are retained besides the outgoing hash.
HISTORY_REPLY_VISIBLE denotes visible but marked incomplete evidence;
HISTORY_RESPONSE denotes a complete returned record, not runtime readiness.
Neither authorizes a follow-up, closes any tab, or wakes Dot. See status JOB_ID
or events for recorded evidence. Existing browser dispatch remains independent.
