# n8n integration (Phase 4)

The recorder is n8n-ready out of the box: one node to launch a bot, one webhook to receive the results.

## 1. Auto-join from Google Calendar

Workflow: **Google Calendar Trigger** (event starts, filter events containing a `join.freeconferencecall.com` link) → **HTTP Request**:

- Method: `POST`
- URL: `http://<vps-host>:3005/api/join` (same Docker network: `http://recorder:3005/api/join`)
- Authentication: Header Auth → `Authorization: Bearer <API_SECRET_KEY>`
- Body (JSON):

```json
{
  "meeting_url": "{{ $json.description.match(/https:\/\/join\.freeconferencecall\.com\/[^\s"]+/)[0] }}",
  "platform": "freeconferencecall",
  "bot_name": "Note Taker",
  "webhook_url": "https://n8n.yourdomain.com/webhook/meeting-complete"
}
```

## 2. Receive the results

Workflow: **Webhook** node at `/webhook/meeting-complete` → branch on `{{ $json.body.status }}`:

- `completed` → (optional) **OpenAI/other LLM** node: summarize `{{ $json.body.transcript_text }}` into executive summary + decisions + action items → **Telegram**/**WhatsApp**/**Email** node with `{{ $json.body.files.public_video_url }}` (or the local path) and the summary.
- `failed` → notify yourself with `{{ $json.body.error }}`.

## 3. Manual trigger from Telegram

Workflow: **Telegram Trigger** → **HTTP Request** (same `/api/join` call with the URL from the message) → reply with `{{ $json.body.job_id }}`.
