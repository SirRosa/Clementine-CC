# CC Lite: direct conversation URL

In the local state configuration enable `direct_url: true` together with `mode: "live"`, `background_tab: true` and `continuous: true`. The existing configured `url` is the session's anchor, not the recipient for a direct submission. Restart the armed native session once after switching this mode on. Subsequent destination changes do not require rearming, restarting Chrome, or editing the configuration.

```text
python bridge.py --state <local-state> ready
python bridge.py --state <local-state> send --url <ChatGPT-conversation-URL> --file <UTF-8-message.txt>
python bridge.py --state <local-state> status <job-id>
```

The optional address book still works with `--to`; `--url` does not use it. Standard conversation links and project conversation links are normalized to `https://chatgpt.com/c/<conversation-id>`; query and fragment aren't sent to the browser. Shared links, other sites, credentials in URLs and arbitrary routes aren't supported. Chrome still uses the signed-in user's existing access. No new browser permission, credential or endpoint is introduced.

Each job is pinned to one exact URL. The existing background-tab ownership, one-in-flight job, delivery receipt, and no-retry-on-uncertainty behavior still applies. These restrictions apply to tab ownership and dispatch, not to the identities in the book. Direct mode never chooses the session anchor as a fallback for a missing recipient. The existing payload limit is 8192 UTF-8 bytes.

Verification: `python -B cc-lite/test_direct_url.py -v` checks two distinct unlisted recipients in one native session, UTF-8 and multiline bodies, rejection of foreign URLs, and receipt binding. Browser worker is unchanged; a live Chrome run of direct URL is separate from the earlier address-book pilot.
