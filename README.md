# LucideSEO for EmDash

Bring the pages you approve in [LucideSEO](https://lucideseo.com) into your [EmDash](https://emdashcms.com) site as drafts. When you publish one, LucideSEO records its live address and tracks how it does in search and AI answers.

LucideSEO finds what your buyers search for and ask AI tools, writes pages that answer them, and shows which pages bring visits. This plugin is the bridge for EmDash sites.

## What it does

- Every hour (or when you click **Get approved pages now**), it asks LucideSEO for pages you've approved.
- Each new page becomes a **draft** in the collection you choose: title, body as rich text (headings, paragraphs, bold, links, lists and tables), excerpt, meta title and meta description, and the suggested URL slug.
- Nothing goes live on its own. You review the draft in EmDash and publish it.
- When you publish a page it brought in, the plugin tells LucideSEO the page's live address.

Each page comes in once. Make changes in LucideSEO before you approve a page.

## Set it up

1. In LucideSEO, open **Settings → API & MCP** and create an API key. It starts with `lseo_`.
2. In the EmDash admin, install the **LucideSEO** plugin from the plugin registry. Your site needs a [sandbox runner](https://docs.emdashcms.com/plugins/installing/).
3. Open **LucideSEO** in the admin menu. Paste the API key, enter the collection's slug (for example `posts`) and save.
4. Click **Get approved pages now**, or wait for the hourly check.

The collection needs a title field (text) and a rich text (Portable Text) field. An `excerpt`, `summary` or `description` text field gets the meta description, and EmDash's SEO panel gets the meta title and description when the collection has it turned on.

## Permissions

| Capability | Why |
| --- | --- |
| `content:read` | Notice when you publish a page it brought in, and find its public address. |
| `content:write` | Create the drafts. |
| `schema:read` | Find the collection's title, body and excerpt fields. |
| `network:request` (`mcp.lucideseo.com` only) | Ask LucideSEO for approved pages and report live addresses. |

## Privacy

The plugin talks to one place: LucideSEO's server at `mcp.lucideseo.com`, using your API key. It sends the page IDs it imports and the live addresses of pages you publish. It doesn't send your other content, your visitors' data or anything else. EmDash stores the API key encrypted. See LucideSEO's [privacy policy](https://lucideseo.com/privacy/).

## Develop

```sh
npm install
npm run validate
npm run typecheck
npm test
npm run build
```

`npm test` builds the plugin and runs it through EmDash's production sandbox, with LucideSEO's server faked.

To try it on a local EmDash site, run `npm run dev` here, then in the site run `npm install file:../path/to/this` and add `emdash({ sandboxed: [lucideseo] })` with `import lucideseo from "lucideseo-emdash-plugin"`.

Bump `version` in `package.json` for every release, and always when `capabilities` or `allowedHosts` change.

## License

MIT
