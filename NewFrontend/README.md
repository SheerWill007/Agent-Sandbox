# Agent Sandbox website

The landing page at <https://agent-sandboxx.vercel.app>: a static Astro site that introduces the project and links to the repository documentation.

## Development

Use Node.js 22.23 or newer.

```sh
npm ci
npm run dev    # Local server at http://localhost:4321
npm run check  # Type-check
npm test       # Build, then verify links, assets and metadata
```

## Structure

| Path | Contents |
|---|---|
| `src/data/site.ts` | Author, repository and documentation links |
| `src/layouts/SiteLayout.astro` | Page shell, SEO metadata and structured data |
| `src/pages/index.astro` | Page content and interactions |
| `src/styles/agent-sandbox.css` | Styles |
| `public/fonts` | Self-hosted fonts with their OFL licenses |

## Deployment

Vercel builds this directory. To host elsewhere, set the public URL so canonical and social links are correct, and add `--base` when serving from a sub-path:

```sh
npx astro build --site https://example.com --base /agent-sandbox
```
