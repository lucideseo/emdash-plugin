import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

import { exportSections } from "../src/lucideseo";
import { sectionsToPortableText } from "../src/portable-text";

const MCP = "https://mcp.lucideseo.com/";
const KEY = "lseo_test_0123456789abcdef";
const PAGE_ID = "6f1c2b8e-0000-4000-8000-000000000001";
const OTHER_ID = "6f1c2b8e-0000-4000-8000-000000000002";

// A fixed test-only key, so secret settings can be encrypted in the test sandbox.
process.env.EMDASH_ENCRYPTION_KEY = "emdash_enc_v1_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
});

/** A JSON-RPC answer from LucideSEO's MCP server. */
function toolResult(structured: Record<string, unknown>) {
	const body = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured, isError: false } };
	return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

const listing = () =>
	toolResult({
		items: [
			{ contentItemId: PAGE_ID, title: "Acme alternatives", pageType: "alternative", targetKeyword: "acme alternatives", status: "approved", exportable: true, updatedAt: "2026-12-15T10:00:00.000Z" },
			{ contentItemId: OTHER_ID, title: "Still in review", pageType: "blog", targetKeyword: "review", status: "in_review", exportable: false, updatedAt: "2026-12-15T10:00:00.000Z" },
		],
	});

const exported = () =>
	toolResult({
		contentItemId: PAGE_ID,
		versionId: "v-1",
		pageType: "alternative",
		targetKeyword: "acme alternatives",
		title: "Acme alternatives for growing teams",
		metaTitle: "Acme alternatives",
		metaDescription: "Compare Acme alternatives for growing teams.",
		slug: "acme-alternatives",
		format: "markdown",
		body: "<!-- LucideSEO export\nMeta title: Acme alternatives\nMeta description: Compare Acme alternatives for growing teams.\n-->\n\n# Acme alternatives for growing teams\n\n## Why teams switch\n\nTeams want **clear pricing**.\n\n## Choosing well\n\n- Run a pilot\n- Ask the team\n",
	});

const sentBody = (request: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>;

async function setUp() {
	host = await createPluginRuntimeTestHost({ site: { name: "Blog", url: "https://blog.example.com" } });
	await host.fixtures.collection({
		slug: "posts",
		label: "Posts",
		urlPattern: "/posts/{slug}",
		hasSeo: true,
		fields: [
			{ slug: "title", label: "Title", type: "string" },
			{ slug: "content", label: "Content", type: "portableText" },
			{ slug: "excerpt", label: "Excerpt", type: "text" },
		],
	});
	await host.actions.plugin.activate();
	return host;
}

describe("exported pages as Portable Text", () => {
	it("drops the export's comment and title and keeps each section", () => {
		const sections = exportSections("<!-- LucideSEO export\nMeta title: A\n-->\n\n# Title\n\n## One\n\nFirst.\n\n## Two\n\nSecond.\n");
		expect(sections).toEqual([
			{ heading: "One", body: "First." },
			{ heading: "Two", body: "Second." },
		]);
		const blocks = sectionsToPortableText(sections);
		expect(blocks.map((block) => ("style" in block ? block.style : block._type))).toEqual(["h2", "normal", "h2", "normal"]);
	});
});

describe("settings page", () => {
	it("saves the API key encrypted and never shows it again", async () => {
		const host = await setUp();
		const page = await host.admin.submit("/settings", "save", { apiKey: KEY, collection: "posts", autoSync: true });
		expect(JSON.stringify(page)).not.toContain(KEY);
		expect(JSON.stringify(await host.inspect.settings.raw("apiKey"))).not.toContain(KEY);
		// The plugin can still read it: the next check sends it to LucideSEO.
		await host.http.respond(MCP, toolResult({ items: [] }));
		await host.admin.act("/settings", "sync_now");
		const auth = Object.entries(host.http.requests()[0]!.headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];
		expect(auth).toBe(`Bearer ${KEY}`);
	});

	it("refuses something that isn't a LucideSEO key", async () => {
		const host = await setUp();
		const wrong = "not-a-lucideseo-key";
		const page = await host.admin.submit("/settings", "save", { apiKey: wrong, collection: "posts", autoSync: true });
		expect(JSON.stringify(page)).toContain("starts with lseo_");
		expect(await host.inspect.setting("apiKey")).toBeNull();
	});

	it("schedules an hourly check when activated", async () => {
		const host = await setUp();
		expect(JSON.stringify(await host.inspect.scheduledTasks())).toContain("sync");
	});
});

describe("bringing approved pages in", () => {
	it("creates each approved page once, as a draft with its title, body and excerpt", async () => {
		const host = await setUp();
		await host.fixtures.plugin.setting("apiKey", KEY);
		await host.http.respond(MCP, listing());
		await host.http.respond(MCP, exported());
		const page = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(page)).toContain("1 page brought in as a draft");

		const requests = host.http.requests();
		expect(requests).toHaveLength(2);
		const auth = Object.entries(requests[0]!.headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];
		expect(auth).toBe(`Bearer ${KEY}`);
		expect(sentBody(requests[1]!)).toMatchObject({ method: "tools/call", params: { name: "export_page", arguments: { contentItemId: PAGE_ID } } });

		const [entry] = await host.inspect.content.list("posts");
		expect(entry).toMatchObject({ status: "draft", data: { title: "Acme alternatives for growing teams", excerpt: "Compare Acme alternatives for growing teams." } });
		const body = entry!.data.content as Array<Record<string, unknown>>;
		expect(body[0]).toMatchObject({ _type: "block", style: "h2", children: [{ text: "Why teams switch" }] });
		expect(JSON.stringify(body)).toContain('"marks":["strong"]');
		expect(body.filter((block) => block.listItem === "bullet")).toHaveLength(2);

		// A second check finds nothing new and asks LucideSEO only for the list.
		host.http.clear();
		await host.http.respond(MCP, listing());
		const again = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(again)).toContain("No new approved pages");
		expect(host.http.requests()).toHaveLength(1);
		expect(await host.inspect.content.list("posts")).toHaveLength(1);
	});

	it("works with a collection that has no SEO panel or excerpt", async () => {
		const host = await setUp();
		await host.fixtures.collection({
			slug: "articles",
			label: "Articles",
			fields: [
				{ slug: "headline", label: "Headline", type: "string" },
				{ slug: "body", label: "Body", type: "portableText" },
			],
		});
		await host.fixtures.plugin.setting("apiKey", KEY);
		await host.fixtures.plugin.setting("collection", "articles");
		await host.http.respond(MCP, listing());
		await host.http.respond(MCP, exported());
		const page = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(page)).toContain("1 page brought in as a draft");
		const [entry] = await host.inspect.content.list("articles");
		expect(entry).toMatchObject({ status: "draft", data: { headline: "Acme alternatives for growing teams" } });
		expect(Array.isArray(entry!.data.body)).toBe(true);
	});

	it("says which collection is missing", async () => {
		const host = await setUp();
		await host.fixtures.plugin.setting("apiKey", KEY);
		await host.fixtures.plugin.setting("collection", "blog");
		const page = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(page)).toContain('There\'s no \\"blog\\" collection');
		expect(host.http.requests()).toHaveLength(0);
	});

	it("says what to fix when LucideSEO refuses the key", async () => {
		const host = await setUp();
		await host.fixtures.plugin.setting("apiKey", KEY);
		await host.http.respond(MCP, new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }), { status: 401 }));
		const page = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(page)).toContain("didn't accept the API key");
		expect(await host.inspect.content.list("posts")).toHaveLength(0);
	});

	it("asks for the API key before checking", async () => {
		const host = await setUp();
		const page = await host.admin.act("/settings", "sync_now");
		expect(JSON.stringify(page)).toContain("Add your LucideSEO API key first");
		expect(host.http.requests()).toHaveLength(0);
	});
});

describe("publishing", () => {
	it("tells LucideSEO the live address when an editor publishes a page it brought in", async () => {
		const host = await setUp();
		await host.fixtures.plugin.setting("apiKey", KEY);
		await host.http.respond(MCP, listing());
		await host.http.respond(MCP, exported());
		await host.admin.act("/settings", "sync_now");
		const [entry] = await host.inspect.content.list("posts");

		host.http.clear();
		await host.http.respond(MCP, toolResult({ ok: true, url: "https://blog.example.com/posts/acme-alternatives", recordedAt: "2026-12-15T12:00:00.000Z" }));
		const published = await host.actions.content.publish("posts", entry!.id);
		expect(published.success).toBe(true);
		// The slug LucideSEO suggested was staged on the draft and goes live with it.
		expect(await host.inspect.content.get("posts", entry!.id)).toMatchObject({ status: "published", slug: "acme-alternatives" });
		await host.waitForDeferredTasks();

		const requests = host.http.requests();
		expect(requests).toHaveLength(1);
		expect(sentBody(requests[0]!)).toMatchObject({
			params: { name: "mark_published", arguments: { contentItemId: PAGE_ID, url: "https://blog.example.com/posts/acme-alternatives" } },
		});
	});

	it("ignores entries it didn't bring in", async () => {
		const host = await setUp();
		await host.fixtures.plugin.setting("apiKey", KEY);
		const entry = await host.fixtures.content("posts", { slug: "hello", data: { title: "Hello" } });
		await host.actions.content.publish("posts", entry.id);
		await host.waitForDeferredTasks();
		expect(host.http.requests()).toHaveLength(0);
	});
});
