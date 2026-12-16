# ClassyMail MCP server

A stdio MCP server (`mcp/server.ts`) that exposes your classified Gmail inbox to AI clients.
It works from any working directory (it resolves the project root itself) and logs to stderr only.

```bash
npm run mcp          # starts the server on stdio (normally launched by a client, not by hand)
```

## Tools

| Tool | Input | Returns |
|---|---|---|
| `search_emails` | `query?`, `category?`, `tag?`, `sentiment?`, `from?`, `since?`, `until?`, `limit` (1-50, default 20) | Newest-first list: id, receivedAt, from, subject, category, company, role, sentiment, eventAt, tags, aiSummary. `query` matches subject, snippet, organization and topic (stored as `company` and `role`). |
| `get_email` | `id` | Full detail incl. `bodyText` (max 3000 chars, `bodyTruncated` flag), deadline, meeting link, board card. |
| `list_cards` | `stage?` (new/in_progress/action/scheduled/done/dismissed), `company?` (organization), `limit` | Board cards (emails grouped by organization and topic) with `latestEmailSubject` and `nextEventAt`. |
| `upcoming_events` | `days` (default 7) | Meeting and action-needed emails with `eventAt` in the next N days, soonest first, plus `eventAtLocal` in `APP_TIMEZONE`. |
| `get_daily_summary` | `date?` (YYYY-MM-DD, default today in `APP_TIMEZONE`), `regenerate?` | Stored markdown + stats. Generated only if missing or `regenerate=true` (needs Gemini config). |
| `tag_email` | `emailId`, `tags[]`, `remove?` | Adds tags (source `manual`, fires outgoing webhooks) or removes them. |
| `sync_now` | none | Runs Gmail sync + classification; returns fetched/classified/skipped/failed/remaining counts. Needs Google + Gemini config. |
| `inbox_stats` | `days` (default 30) | Counts per category and board stage, plus `priority` (important + action_needed + meeting + update + receipt), `spam` and `priorityRate = priority / totalEmails` (null when there are no emails). |

List results are returned as `{ "count": n, "items": [...] }`. Errors come back as `isError: true` with a message.

## Claude Code

```bash
claude mcp add classymail -- npx tsx /absolute/path/to/classymail/mcp/server.ts
```

## Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "classymail": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/classymail/mcp/server.ts"]
    }
  }
}
```

If `npx` can't find tsx from Desktop's environment, use the absolute `node_modules/.bin/tsx` path as the command
(this is what `mcpo.config.json` does, with a repo-relative path).

## Over HTTP/OpenAPI with mcpo

[mcpo](https://github.com/open-webui/mcpo) wraps MCP servers as an OpenAPI server.

```bash
export MCPO_API_KEY=$(openssl rand -hex 24)   # or put it in .env
npm run mcpo                                    # uvx mcpo --port ${MCPO_PORT:-8000} --config mcpo.config.json
```

Requires [uv](https://docs.astral.sh/uv/): `curl -LsSf https://astral.sh/uv/install.sh | sh`.

In config mode every server is mounted under its config name, so each tool is `POST /classymail/<tool>`.
Interactive docs: <http://localhost:8000/docs> (per-server spec: `/classymail/docs`).

```bash
curl -s -X POST http://localhost:8000/classymail/upcoming_events \
  -H "Authorization: Bearer $MCPO_API_KEY" -H "Content-Type: application/json" \
  -d '{"days": 7}'

curl -s -X POST http://localhost:8000/classymail/search_emails \
  -H "Authorization: Bearer $MCPO_API_KEY" -H "Content-Type: application/json" \
  -d '{"query": "invoice", "category": "receipt", "limit": 5}'

curl -s -X POST http://localhost:8000/classymail/tag_email \
  -H "Authorization: Bearer $MCPO_API_KEY" -H "Content-Type: application/json" \
  -d '{"emailId": "<id>", "tags": ["follow-up"]}'
```

`mcpo.config.json` uses paths relative to the repo root; `npm run mcpo` starts from there.
`tag_email` and `sync_now` are write/side-effecting tools: keep the API key secret and don't expose the port publicly.

## Open WebUI

1. Start mcpo (above).
2. In Open WebUI: Settings > Tools (or Admin Settings > External Tools) > add a connection.
3. URL: `http://localhost:8000/classymail` (use `http://host.docker.internal:8000/classymail` if Open WebUI runs in Docker).
4. Auth: Bearer, with your `MCPO_API_KEY`.
5. Enable the `classymail` tool server in a chat.
