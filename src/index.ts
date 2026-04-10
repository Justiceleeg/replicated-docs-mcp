import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";

const DOCS_BASE_URL = "https://docs.replicated.com";
const ALGOLIA_APP_ID = "GHHO0O7LF5";
const ALGOLIA_API_KEY = "94355b8c51360cebbfff7519ab737aa8";
const ALGOLIA_INDEX = "Replicated Docs";

interface AlgoliaHit {
	url: string;
	content: string | null;
	type: string;
	hierarchy: Record<string, string | null>;
	_snippetResult?: {
		content?: { value: string };
	};
}

interface AlgoliaResponse {
	hits: AlgoliaHit[];
	nbHits: number;
}

function extractPath(url: string): string {
	return url.replace(DOCS_BASE_URL, "").replace(/#.*$/, "");
}

function normalizePath(path: string): string {
	return path.replace(/^\//, "").replace(/\.md$/, "");
}

export class ReplicatedDocsMCP extends McpAgent {
	server = new McpServer({
		name: "replicated-docs",
		version: "0.1.0",
		description:
			"Search and read Replicated public product docs (docs.replicated.com) — Embedded Cluster, KOTS, Helm, kURL, APIs, and troubleshooting.",
	});

	// Cache: slug (last path segment) -> full .md path from llms.txt
	private pathMap: Map<string, string> | null = null;
	private pathMapFetchedAt = 0;
	private static CACHE_TTL = 3600_000; // 1 hour

	private async getPathMap(): Promise<Map<string, string>> {
		const now = Date.now();
		if (this.pathMap && now - this.pathMapFetchedAt < ReplicatedDocsMCP.CACHE_TTL) {
			return this.pathMap;
		}

		const res = await fetch(`${DOCS_BASE_URL}/llms.txt`);
		if (!res.ok) return this.pathMap || new Map();

		const text = await res.text();
		const map = new Map<string, string>();

		// Parse lines like: - [Title](https://docs.replicated.com/path/to/page.md): description
		const linkRegex = /\[.*?\]\(https:\/\/docs\.replicated\.com\/(.*?\.md)\)/g;
		let match;
		while ((match = linkRegex.exec(text)) !== null) {
			const mdPath = match[1];
			const slug = mdPath.replace(/\.md$/, "").split("/").pop()!;
			map.set(slug, mdPath);
		}

		this.pathMap = map;
		this.pathMapFetchedAt = now;
		return map;
	}

	private resolveToMdPath(algoliaPath: string, pathMap: Map<string, string>): string {
		const slug = algoliaPath.replace(/^\//, "").split("/").pop()!;
		const resolved = pathMap.get(slug);
		return resolved ? `/${resolved}` : algoliaPath;
	}

	async init() {
		this.server.tool(
			"docs_search",
			"Search Replicated documentation by keyword. Returns matching page titles, paths, and snippets. Use the path with docs_get to read full page content.",
			{
				query: z.string().describe("Search keywords"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(20)
					.optional()
					.describe("Maximum results to return (default 5)"),
			},
			async ({ query, limit }) => {
				const hitsPerPage = limit ?? 5;
				const url = `https://${ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/${encodeURIComponent(ALGOLIA_INDEX)}/query`;

				const res = await fetch(url, {
					method: "POST",
					headers: {
						"X-Algolia-Application-Id": ALGOLIA_APP_ID,
						"X-Algolia-API-Key": ALGOLIA_API_KEY,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						query,
						hitsPerPage: hitsPerPage * 5, // over-fetch to find content hits for dedup
						attributesToRetrieve: ["hierarchy", "url", "content", "type"],
						attributesToSnippet: ["content:40"],
					}),
				});

				if (!res.ok) {
					const text = await res.text().catch(() => "");
					return {
						content: [{ type: "text" as const, text: `Algolia search failed: ${res.status} — ${text}` }],
						isError: true,
					};
				}

				const data = (await res.json()) as AlgoliaResponse;
				const pathMap = await this.getPathMap();

				// Group hits by page URL (Algolia indexes per-heading)
				const hitsByPage = new Map<string, AlgoliaHit[]>();
				for (const hit of data.hits) {
					const pagePath = extractPath(hit.url);
					if (!hitsByPage.has(pagePath)) hitsByPage.set(pagePath, []);
					hitsByPage.get(pagePath)!.push(hit);
				}

				const results: Array<{
					title: string;
					section: string | null;
					path: string;
					snippet: string;
					url: string;
				}> = [];

				for (const [pagePath, hits] of hitsByPage) {
					// Prefer a hit with content for a better snippet
					const bestHit =
						hits.find((h) => h._snippetResult?.content?.value || h.content) || hits[0];
					// Use the first hit for title (usually the most relevant heading)
					const titleHit = hits[0];

					// Build snippet: prefer content, fall back to hierarchy breadcrumb
					let snippet =
						bestHit._snippetResult?.content?.value?.replace(/<[^>]*>/g, "") ||
						bestHit.content ||
						"";
					if (!snippet) {
						const h = bestHit.hierarchy;
						snippet = [h.lvl0, h.lvl1, h.lvl2, h.lvl3]
							.filter(Boolean)
							.join(" > ");
					}

					results.push({
						title: titleHit.hierarchy.lvl1 || titleHit.hierarchy.lvl0 || "Untitled",
						section: titleHit.hierarchy.lvl2 || titleHit.hierarchy.lvl3 || null,
						path: this.resolveToMdPath(pagePath, pathMap),
						snippet,
						url: titleHit.url,
					});

					if (results.length >= hitsPerPage) break;
				}

				if (results.length === 0) {
					return {
						content: [
							{
								type: "text" as const,
								text: `No results found for "${query}". Try broader search terms or use docs_topics to browse the topic index.`,
							},
						],
					};
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(results, null, 2),
						},
					],
				};
			},
		);

		this.server.tool(
			"docs_get",
			"Fetch a Replicated documentation page as raw markdown. Use a path from docs_search results, e.g. '/vendor/vendor-portal-creating-account'.",
			{
				path: z
					.string()
					.describe(
						"Doc page path, e.g. 'vendor/vendor-portal-creating-account'. Leading slash and .md extension are optional.",
					),
			},
			async ({ path }) => {
				const normalized = normalizePath(path);
				let url = `${DOCS_BASE_URL}/${normalized}.md`;

				let res = await fetch(url);

				// If 404, try resolving via llms.txt path map
				if (!res.ok) {
					const pathMap = await this.getPathMap();
					const slug = normalized.split("/").pop()!;
					const resolved = pathMap.get(slug);
					if (resolved) {
						const resolvedNormalized = normalizePath(resolved);
						url = `${DOCS_BASE_URL}/${resolvedNormalized}.md`;
						res = await fetch(url);
					}
				}

				if (!res.ok) {
					return {
						content: [
							{
								type: "text" as const,
								text: `Failed to fetch doc page: ${res.status} — ${url}`,
							},
						],
						isError: true,
					};
				}

				const text = await res.text();
				return {
					content: [{ type: "text" as const, text }],
				};
			},
		);

		this.server.tool(
			"docs_topics",
			"Browse the curated Replicated documentation topic index (~80 key topics with titles, descriptions, and paths). Use this to discover what documentation is available before searching.",
			{},
			async () => {
				const res = await fetch(`${DOCS_BASE_URL}/llms.txt`);

				if (!res.ok) {
					return {
						content: [
							{
								type: "text" as const,
								text: `Failed to fetch topic index: ${res.status}`,
							},
						],
						isError: true,
					};
				}

				const text = await res.text();
				return {
					content: [{ type: "text" as const, text }],
				};
			},
		);
	}
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);

		if (url.pathname === "/mcp") {
			return ReplicatedDocsMCP.serve("/mcp").fetch(request, env, ctx);
		}

		if (url.pathname === "/") {
			return new Response(
				"Replicated Docs MCP Server\n\nConnect with: claude mcp add replicated-docs --transport http <this-url>/mcp\n",
				{ headers: { "Content-Type": "text/plain" } },
			);
		}

		return new Response("Not found", { status: 404 });
	},
};
