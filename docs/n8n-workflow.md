# n8n integration (Phase 4)

The recorder is n8n-ready: one node to launch a bot, one webhook to receive the results. Two rules before you automate anything:

1. **Explicit opt-in per meeting.** Never auto-record every event that happens to contain a meeting link. Only meetings you deliberately tag get a bot, and even then a confirmation step should gate the join.
2. **Participants must know.** Send a notice to invitees before the meeting, and join with a transparent bot name. Recording laws differ by country; when in doubt, get explicit consent.

## 1. Opt-in auto-join from Google Calendar

Workflow: **Google Calendar Trigger** → **IF** node → **Telegram (confirm)** → **HTTP Request**.

- **IF** node: continue only when the event is explicitly tagged, e.g. the title contains `[record]` (`{{ $json.summary.includes('[record]') }}`). Untagged events are ignored, even if they contain a `join.freeconferencecall.com` link.
- **Telegram confirm**: send yourself "Record *{{ $json.summary }}* at {{ $json.start.dateTime }}?" and continue only on your Yes (Telegram inline keyboard + Wait node, or a manual confirmation in n8n). This is the consent gate: nothing joins without your per-meeting approval.
- **Participant notice** (before the HTTP join): email or message the invitees — "This meeting will be recorded by my assistant for notes." Attendee emails are in `{{ $json.attendees }}`.
- **HTTP Request**:
  - Method: `POST`
  - URL: `https://recorder.yourdomain.com/api/join` (TLS reverse proxy — see README "Remote access")
  - Authentication: Header Auth → `Authorization: Bearer <API_SECRET_KEY>`
  - Body (JSON):

```json
{
  "meeting_url": "{{ $json.description.match(/https:\/\/join\.freeconferencecall\.com\/[^\s\"]+/)[0] }}",
  "platform": "freeconferencecall",
  "bot_name": "Recording bot",
  "webhook_url": "https://n8n.yourdomain.com/webhook/meeting-complete"
}
```

## 2. Receive the results — privately by default

Workflow: **Webhook** node at `/webhook/meeting-complete` → branch on `{{ $json.body.status }}`:

- `completed` → (optional) LLM node: summarize `{{ $json.body.transcript_text }}` → send **to yourself only** (your own Telegram chat / your own email) with the summary and artifact path or URL. Do not forward recordings or transcripts to other people or services unless you deliberately configure that per meeting — transcripts contain everything everyone said.
- `failed` → notify yourself with `{{ $json.body.error }}`.

## 3. Manual trigger from Telegram

Workflow: **Telegram Trigger** (a message from your own chat containing a meeting link) → **HTTP Request** (same `/api/join` call) → reply with `{{ $json.body.job_id }}`. Because you send the link yourself for that specific call, the message itself is the opt-in; the participant-notice step still applies.
