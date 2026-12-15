// A small client for LucideSEO's MCP server: one JSON-RPC `tools/call` per request, authorized with a
// LucideSEO API key. Only the three tools this plugin needs are used.

import type { PluginContext } from "emdash/plugin";

export const LUCIDESEO_MCP_URL = "https://mcp.lucideseo.com/";

export class LucideSEOError extends Error {
	constructor(
		message: string,
		readonly kind: "auth" | "limit" | "tool" | "network",
	) {
		super(message);
		this.name = "LucideSEOError";
	}
}

export type ContentListItem = {
	contentItemId: string;
	title: string;
	targetKeyword: string;
	status: string;
	exportable: boolean;
	updatedAt: string;
};

export type ExportedPage = {
	contentItemId: string;
	versionId: string;
	title: string;
	metaTitle: string;
	metaDescription: string;
	slug: string;
	body: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

async function callTool(ctx: PluginContext, apiKey: string, name: string, args: Record<string, unknown>) {
	if (!ctx.http) throw new LucideSEOError("This plugin needs the network:request capability.", "network");
	let response: Response;
	try {
		response = await ctx.http.fetch(LUCIDESEO_MCP_URL, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
		});
	} catch {
		throw new LucideSEOError("Couldn't reach LucideSEO. Try again in a few minutes.", "network");
	}
	if (response.status === 401 || response.status === 403) {
		throw new LucideSEOError("LucideSEO didn't accept the API key. Create a new key in LucideSEO under Settings → API & MCP.", "auth");
	}
	if (response.status === 429) throw new LucideSEOError("LucideSEO is busy. It will try again at the next check.", "limit");
	const body: unknown = await response.json().catch(() => null);
	if (!response.ok || !isRecord(body)) throw new LucideSEOError(`LucideSEO answered with an error (${response.status}).`, "network");
	if (isRecord(body.error)) throw new LucideSEOError(String(body.error.message ?? "LucideSEO answered with an error."), "tool");
	const result = body.result;
	if (!isRecord(result)) throw new LucideSEOError("LucideSEO sent an answer this plugin doesn't understand.", "tool");
	if (result.isError === true) {
		const first = Array.isArray(result.content) ? result.content[0] : null;
		throw new LucideSEOError(isRecord(first) && typeof first.text === "string" ? first.text : "LucideSEO couldn't do that.", "tool");
	}
	if (!isRecord(result.structuredContent)) throw new LucideSEOError("LucideSEO sent an answer this plugin doesn't understand.", "tool");
	return result.structuredContent;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** Every page in the workspace, with its status. */
export async function listContent(ctx: PluginContext, apiKey: string): Promise<ContentListItem[]> {
	const data = await callTool(ctx, apiKey, "list_content", {});
	const items = Array.isArray(data.items) ? data.items : [];
	return items.filter(isRecord).map((item) => ({
		contentItemId: str(item.contentItemId),
		title: str(item.title),
		targetKeyword: str(item.targetKeyword),
		status: str(item.status),
		exportable: item.exportable === true,
		updatedAt: str(item.updatedAt),
	}));
}

/** An approved page as Markdown, with its title, meta title, meta description and suggested slug. */
export async function exportPage(ctx: PluginContext, apiKey: string, contentItemId: string): Promise<ExportedPage> {
	const data = await callTool(ctx, apiKey, "export_page", { contentItemId, format: "markdown" });
	return {
		contentItemId: str(data.contentItemId) || contentItemId,
		versionId: str(data.versionId),
		title: str(data.title),
		metaTitle: str(data.metaTitle),
		metaDescription: str(data.metaDescription),
		slug: str(data.slug),
		body: str(data.body),
	};
}

/** Tells LucideSEO where a page went live, so its search results are matched to it. */
export async function markPublished(ctx: PluginContext, apiKey: string, contentItemId: string, url: string) {
	await callTool(ctx, apiKey, "mark_published", { contentItemId, url });
}

/**
 * The sections of an exported Markdown page. The export starts with an HTML comment (meta title and
 * description) and an H1 title, then one "## " heading per section.
 */
export function exportSections(markdown: string): Array<{ heading: string; body: string }> {
	const text = markdown.replace(/^\s*<!--[\s\S]*?-->\s*/, "").replace(/^#\s+.*(\n|$)/, "");
	const sections: Array<{ heading: string; body: string }> = [];
	let current: { heading: string; lines: string[] } | null = null;
	const intro: string[] = [];
	for (const line of text.split("\n")) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading) {
			if (current) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
			current = { heading: heading[1]!, lines: [] };
		} else if (current) current.lines.push(line);
		else intro.push(line);
	}
	if (current) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
	const lead = intro.join("\n").trim();
	return lead ? [{ heading: "", body: lead }, ...sections] : sections;
}
