import type { PluginContext, SandboxedPlugin } from "emdash/plugin";

import { LAST_RUN_KEY, PAGES_PER_RUN, readSettings, reportPublished, syncApprovedPages, type RunResult } from "./sync";

const SYNC_TASK = "sync";
/** Every hour, at a minute that isn't the top of the hour. */
const SYNC_SCHEDULE = "17 * * * *";
const COLLECTION_SLUG = /^[a-z][a-z0-9_-]{0,63}$/;

type Interaction = {
	type?: string;
	page?: string;
	action_id?: string;
	values?: Record<string, unknown>;
};

function formatTime(iso: string) {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function runOutcome(run: RunResult) {
	if (run.error) return run.error;
	if (!run.imported) return "No new approved pages.";
	const brought = run.imported === 1 ? "1 page brought in as a draft" : `${run.imported} pages brought in as drafts`;
	return `${brought}${run.waiting ? `, ${run.waiting} more at the next check` : ""}.`;
}

async function settingsPage(ctx: PluginContext) {
	const settings = await readSettings(ctx);
	const lastRun = await ctx.kv.get<RunResult>(LAST_RUN_KEY);
	return {
		blocks: [
			{ type: "header", text: "LucideSEO" },
			{
				type: "section",
				text: "Pages you approve in LucideSEO arrive here as drafts. Review them, then publish. LucideSEO then tracks how each page does in search and AI answers.",
			},
			{
				type: "form",
				block_id: "settings",
				fields: [
					{ type: "secret_input", action_id: "apiKey", label: "LucideSEO API key", has_value: Boolean(settings.apiKey) },
					{ type: "text_input", action_id: "collection", label: "Collection", initial_value: settings.collection },
					{ type: "toggle", action_id: "autoSync", label: "Check for approved pages every hour", initial_value: settings.autoSync },
				],
				submit: { label: "Save", action_id: "save" },
			},
			{
				type: "context",
				text: "Create the API key in LucideSEO under Settings → API & MCP. The collection is its slug in EmDash, for example posts. It needs a title field and a rich text field.",
			},
			{ type: "divider" },
			{
				type: "fields",
				fields: [{ label: "Last check", value: lastRun ? `${formatTime(lastRun.at)}: ${runOutcome(lastRun)}` : "Not checked yet." }],
			},
			{
				type: "actions",
				elements: [{ type: "button", label: "Get approved pages now", action_id: "sync_now", style: "primary" }],
			},
			{
				type: "context",
				text: `Up to ${PAGES_PER_RUN} pages come in each time. Each page comes in once, so make changes in LucideSEO before you approve it.`,
			},
		],
	};
}

async function saveSettings(ctx: PluginContext, values: Record<string, unknown>) {
	const collection = typeof values.collection === "string" ? values.collection.trim().toLowerCase() : "";
	if (collection && !COLLECTION_SLUG.test(collection)) {
		return { ...(await settingsPage(ctx)), toast: { message: "Use the collection's slug, for example posts.", type: "error" } };
	}
	const apiKey = typeof values.apiKey === "string" ? values.apiKey.trim() : "";
	if (apiKey && !apiKey.startsWith("lseo_")) {
		return { ...(await settingsPage(ctx)), toast: { message: "A LucideSEO API key starts with lseo_.", type: "error" } };
	}
	// An empty secret field means "unchanged": it never clears a saved key.
	if (apiKey) await ctx.settings.set("apiKey", apiKey);
	if (collection) await ctx.settings.set("collection", collection);
	if (typeof values.autoSync === "boolean") await ctx.settings.set("autoSync", values.autoSync);
	return { ...(await settingsPage(ctx)), toast: { message: "Settings saved", type: "success" } };
}

async function syncNow(ctx: PluginContext) {
	const run = await syncApprovedPages(ctx);
	const toast = !run
		? { message: "A check is already running. Try again in a minute.", type: "info" }
		: { message: runOutcome(run), type: run.error ? "error" : "success" };
	return { ...(await settingsPage(ctx)), toast };
}

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:install": async (_event, ctx) => {
			if ((await ctx.settings.get<string>("collection")) === null) await ctx.settings.set("collection", "posts");
			if ((await ctx.settings.get<boolean>("autoSync")) === null) await ctx.settings.set("autoSync", true);
		},
		"plugin:activate": async (_event, ctx) => {
			await ctx.cron?.schedule(SYNC_TASK, { schedule: SYNC_SCHEDULE });
		},
		cron: {
			timeout: 30_000,
			handler: async (event, ctx) => {
				if (event.name !== SYNC_TASK) return;
				if (!(await readSettings(ctx)).autoSync) return;
				await syncApprovedPages(ctx);
			},
		},
		"content:afterPublish": {
			timeout: 10_000,
			errorPolicy: "continue",
			handler: async (event, ctx) => {
				const id = event.content.id;
				if (typeof id !== "string") return;
				const slug = typeof event.content.slug === "string" ? event.content.slug : null;
				await reportPublished(ctx, event.collection, { id, slug });
			},
		},
	},
	routes: {
		admin: {
			handler: async (routeCtx, ctx) => {
				const interaction = (routeCtx.input ?? {}) as Interaction;
				if (interaction.type === "page_load" && interaction.page === "/settings") return settingsPage(ctx);
				if (interaction.type === "form_submit" && interaction.action_id === "save") return saveSettings(ctx, interaction.values ?? {});
				if (interaction.type === "block_action" && interaction.action_id === "sync_now") return syncNow(ctx);
				return { blocks: [] };
			},
		},
	},
};

export default plugin;
