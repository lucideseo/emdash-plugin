// Brings pages approved in LucideSEO into an EmDash collection as drafts, and tells LucideSEO the live
// address once an editor publishes one.

import type { PluginContext } from "emdash/plugin";

import { exportPage, exportSections, listContent, LucideSEOError, markPublished } from "./lucideseo";
import { sectionsToPortableText } from "./portable-text";

/** Pages brought in per run. Each one is one request to LucideSEO, well inside the sandbox's limits. */
export const PAGES_PER_RUN = 5;
const LOCK_KEY = "state:lock";
const LOCK_MS = 2 * 60_000;
export const LAST_RUN_KEY = "state:lastRun";

export type Settings = { apiKey: string | null; collection: string; autoSync: boolean };

export async function readSettings(ctx: PluginContext): Promise<Settings> {
	const apiKey = await ctx.settings.get<string>("apiKey");
	const collection = (await ctx.settings.get<string>("collection"))?.trim() || "posts";
	const autoSync = (await ctx.settings.get<boolean>("autoSync")) ?? true;
	return { apiKey: apiKey?.trim() || null, collection, autoSync };
}

/** What the plugin stores for each page it brought in, keyed by the LucideSEO page. */
export type ImportRecord = { entryId: string; collection: string; versionId: string; importedAt: string; liveUrl?: string };
const importKey = (contentItemId: string) => `import:${contentItemId}`;
/** The reverse lookup, keyed by the EmDash entry. */
const entryKey = (entryId: string) => `entry:${entryId}`;

export type RunResult = { at: string; imported: number; waiting: number; error: string | null };

type Fields = { title: string; body: string; excerpt: string | null; hasSeo: boolean; urlPattern: string | null };

/** The collection's title field, its Portable Text body field, and an optional excerpt field. */
export async function resolveFields(ctx: PluginContext, collection: string): Promise<Fields> {
	const info = await ctx.schema?.getCollection(collection);
	if (!info) throw new LucideSEOError(`There's no "${collection}" collection in EmDash. Use the collection's slug, for example posts.`, "tool");
	const text = (slug: string | null | undefined) =>
		info.fields.find((field) => field.slug === slug && (field.type === "string" || field.type === "text"));
	const title = text(info.titleField) ?? text("title") ?? info.fields.find((field) => field.type === "string");
	const bodies = info.fields.filter((field) => field.type === "portableText");
	const body = bodies.find((field) => field.slug === "content" || field.slug === "body") ?? bodies[0];
	if (!title || !body) {
		throw new LucideSEOError(`The "${collection}" collection needs a title field and a rich text (Portable Text) field.`, "tool");
	}
	const excerpt = ["excerpt", "summary", "description"].map(text).find(Boolean);
	return { title: title.slug, body: body.slug, excerpt: excerpt?.slug ?? null, hasSeo: info.hasSeo, urlPattern: info.urlPattern };
}

/** One run at a time: a scheduled run and a click on "Get approved pages now" mustn't both create drafts. */
async function withLock<T>(ctx: PluginContext, run: () => Promise<T>): Promise<T | null> {
	const current = await ctx.kv.getVersioned<{ until: number }>(LOCK_KEY);
	if (current && current.value.until > Date.now()) return null;
	const claimed = await ctx.kv.compareAndSet(LOCK_KEY, current?.revision ?? null, { until: Date.now() + LOCK_MS });
	if (!claimed.applied) return null;
	try {
		return await run();
	} finally {
		await ctx.kv.delete(LOCK_KEY);
	}
}

/** Brings in up to PAGES_PER_RUN approved pages that aren't in EmDash yet. Null when another run is going. */
export async function syncApprovedPages(ctx: PluginContext): Promise<RunResult | null> {
	const settings = await readSettings(ctx);
	const result = await withLock(ctx, async (): Promise<RunResult> => {
		const at = new Date().toISOString();
		if (!settings.apiKey) return { at, imported: 0, waiting: 0, error: "Add your LucideSEO API key first." };
		try {
			if (!ctx.content?.create || !ctx.content.update) throw new LucideSEOError("This plugin needs the content:write capability.", "tool");
			const fields = await resolveFields(ctx, settings.collection);
			const approved = (await listContent(ctx, settings.apiKey)).filter((item) => item.status === "approved" && item.exportable);
			const fresh: typeof approved = [];
			for (const item of approved) {
				if (!(await ctx.kv.get<ImportRecord>(importKey(item.contentItemId)))) fresh.push(item);
			}
			let imported = 0;
			for (const item of fresh.slice(0, PAGES_PER_RUN)) {
				const page = await exportPage(ctx, settings.apiKey, item.contentItemId);
				const data: Record<string, unknown> = {
					[fields.title]: page.title,
					[fields.body]: sectionsToPortableText(exportSections(page.body)),
					...(fields.excerpt ? { [fields.excerpt]: page.metaDescription } : {}),
					...(fields.hasSeo ? { seo: { title: page.metaTitle, description: page.metaDescription } } : {}),
				};
				const entry = await ctx.content.create(settings.collection, data);
				if (page.slug && entry.slug !== page.slug) {
					// The address LucideSEO suggests, unless another entry already has it (then EmDash's own stays).
					await ctx.content.update(settings.collection, entry.id, { slug: page.slug }).catch((error: unknown) => {
						ctx.log.warn("Kept EmDash's slug for a LucideSEO page", { entryId: entry.id, error: String(error) });
					});
				}
				const record: ImportRecord = { entryId: entry.id, collection: settings.collection, versionId: page.versionId, importedAt: new Date().toISOString() };
				await ctx.kv.set(importKey(item.contentItemId), record);
				await ctx.kv.set(entryKey(entry.id), item.contentItemId);
				imported += 1;
			}
			return { at, imported, waiting: Math.max(0, fresh.length - imported), error: null };
		} catch (error) {
			const message = error instanceof LucideSEOError ? error.message : "Something went wrong while bringing pages in. It will try again at the next check.";
			if (!(error instanceof LucideSEOError)) ctx.log.error("LucideSEO sync failed", error);
			return { at, imported: 0, waiting: 0, error: message };
		}
	});
	if (result) await ctx.kv.set(LAST_RUN_KEY, result);
	return result;
}

/** The entry's public address: EmDash's own answer, else the collection's URL pattern on the site's address. */
async function publicUrl(ctx: PluginContext, collection: string, entry: { id: string; slug?: string | null }) {
	const fromHost = await ctx.content?.getPublicUrl?.(collection, entry.id).catch(() => null);
	if (fromHost) return new URL(fromHost, ctx.site.url).toString();
	if (!entry.slug || !ctx.site.url) return null;
	const pattern = (await ctx.schema?.getCollection(collection))?.urlPattern;
	const path = pattern?.includes("{slug}") ? pattern.replace("{slug}", encodeURIComponent(entry.slug)) : `/${collection}/${encodeURIComponent(entry.slug)}`;
	if (/[{}]/.test(path)) return null;
	return new URL(path, ctx.site.url).toString();
}

/** When an entry this plugin brought in is published, LucideSEO records its live address. */
export async function reportPublished(ctx: PluginContext, collection: string, entry: { id: string; slug?: string | null }) {
	const contentItemId = await ctx.kv.get<string>(entryKey(entry.id));
	if (!contentItemId) return;
	const { apiKey } = await readSettings(ctx);
	if (!apiKey) return;
	const url = await publicUrl(ctx, collection, entry);
	if (!url || !/^https?:\/\//.test(url)) return;
	const record = await ctx.kv.get<ImportRecord>(importKey(contentItemId));
	if (record?.liveUrl === url) return;
	try {
		await markPublished(ctx, apiKey, contentItemId, url);
		if (record) await ctx.kv.set(importKey(contentItemId), { ...record, liveUrl: url });
	} catch (error) {
		ctx.log.warn("Couldn't tell LucideSEO where a page went live", { entryId: entry.id, error: String(error) });
	}
}
