# Replicated Docs MCP Server

## Why just linking to `https://docs.replicated.com/` doesn't work

When an agent is told "check the Replicated docs," here's what actually happens:

1. **The homepage is a dead end.** `WebFetch` on `https://docs.replicated.com/` returns a vague summary ("Documentation spans vendor platform management...") with zero navigable URLs. The agent can't follow links, can't browse sections, can't discover anything. It would have to guess URL paths.

2. **WebFetch is lossy.** It runs fetched content through a small summarization model. Even when the docs have a perfect index (`llms.txt`) or clean markdown endpoints (`/{path}.md`), the agent gets a degraded, summarized version — not the actual content. We tested this: asking for `llms.txt` verbatim three times returned summaries instead of the actual URL list.

3. **No search capability.** The docs site has 708 pages. Without search, the agent can't go from "how do I configure air gap" to knowing which specific page to fetch. `llms.txt` only curates ~80 of those 708 pages.

**The core problem is discovery** — the agent needs to find which of 708 pages answers its question. The docs site already has everything needed to solve this (Algolia search index, `.md` endpoints, `llms.txt`), but there's no way for agents to access these directly without the lossy `WebFetch` intermediary.

## What the docs site already provides

- **Algolia DocSearch** — full-text search, public API key `94355b8c51360cebbfff7519ab737aa8`, app ID `GHHO0O7LF5`, index `Replicated Docs`
- **`.md` endpoints** — every page served as clean markdown at `/{path}.md`
- **`llms.txt`** — curated index of ~80 key topics with titles, descriptions, and URLs
- **`llms-full.txt`** — full text dump (too large for targeted queries)
- **Sitemap** — 708 URLs at `/sitemap.xml`

## What this is

A publicly hosted MCP server on Cloudflare Workers that gives any agent direct, unsummarized access to Replicated doc search and retrieval.

### Tools

| Tool | Purpose | Backend |
|------|---------|---------|
| `docs_search(query, limit?)` | Find relevant pages by keyword | Algolia REST API |
| `docs_get(path)` | Fetch a page as raw markdown | `https://docs.replicated.com/{path}.md` |
| `docs_topics()` | Browse the curated topic index | `https://docs.replicated.com/llms.txt` |

### Why hosted

The server needs zero auth (public Algolia key, public docs site), has no state, and is purely read-only:

- **Zero setup for users** — one command: `claude mcp add replicated-docs --transport http https://replicated-docs-mcp.{account}.workers.dev/mcp`
- **Works with any MCP client** — Claude Code, Cursor, Windsurf, custom agents
- **No local build step** — no npm install, no TypeScript compilation
- **Cloudflare Workers free tier** — 100k requests/day, global edge, zero cold starts

### How users install it

```bash
claude mcp add replicated-docs --transport http https://replicated-docs-mcp.{account}.workers.dev/mcp
```

### Precedent

Publicly hosted MCP servers already exist in production:
- Stripe: `https://mcp.stripe.com`
- Sentry: `https://mcp.sentry.dev/mcp`
- GitHub Copilot: `https://api.githubcopilot.com/mcp/`
