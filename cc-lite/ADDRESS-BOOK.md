# CC Lite: address book and background delivery

Keep live configuration and the native host state outside source control. Add a `routes` object to the local JSON configuration, mapping a lowercase alias to its approved exact `https://chatgpt.com/c/…` URL. Keep the existing default `url`, set `background_tab` and `continuous` to true for this mode, and re-arm after editing routes.

```text
python bridge.py --state <local-state> contacts
python bridge.py --state <local-state> ready
python bridge.py --state <local-state> send --to <alias> --file <utf8-message.txt>
python bridge.py --state <local-state> status <job-id>
```

Arm once from a separate ChatGPT tab after enabling the extension. CC Lite opens the selected conversation in its own background tab and closes it only after confirming delivery and completion. For a history-based receipt, verify the exact destination and current user message plus the subsequent assistant reply before using `confirm-delivery`. The test nonce is the receipt identifier, not the punctuation around it. Do not retry uncertain delivery. An already-open destination is not taken over; ambiguous tab ownership or an unconfirmed close stops the continuous session. Live integration is text only (1–8192 UTF-8 bytes).

## Chrome pilot, 2026-12-05

Three chosen test conversations received distinct user messages. Two tool-owned tabs were confirmed closed automatically. In the middle test the response omitted the final period, which the first test driver mistakenly required, so the session stopped and the operator re-armed once. The last test accepted the verified reply and returned to waiting for the next job. No production conversation or original Command Center installation was changed.

Exact installed source SHA-256:
- `bridge.py`: `3cfda62b2f5487c0a9595471870946571f7e21e6724c52de35a7be9d699f4bb7`
- `extension/worker.js`: `01b0251021e77e747fe81217b715757684d4de26941b33f60e59a3ae2086dcee`

The deployment-specific extension identity, local configuration, recipient addresses, queue and receipts are not included.
