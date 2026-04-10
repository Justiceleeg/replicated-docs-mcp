# replicated-docs-mcp

A hosted MCP server that gives AI agents direct access to search and retrieve [Replicated documentation](https://docs.replicated.com/).

## Install

```bash
claude mcp add replicated-docs --transport http https://replicated-docs-mcp.<account>.workers.dev/mcp
```

## Tools

| Tool | Description |
|------|-------------|
| `docs_search(query, limit?)` | Search all 708 doc pages by keyword via Algolia |
| `docs_get(path)` | Fetch a specific doc page as raw markdown |
| `docs_topics()` | Browse the curated topic index (~80 key topics) |

## Development

```bash
npm install
npm run dev        # Local dev server at http://localhost:8787
npm run deploy     # Deploy to Cloudflare Workers
```

## Why this exists

See [PROPOSAL.md](PROPOSAL.md) for the full problem statement. In short: agents can't discover or retrieve Replicated docs through normal web fetching because the content gets summarized/truncated and there's no search capability.
