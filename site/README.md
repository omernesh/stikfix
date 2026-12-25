# Landing page

The static page for <https://stikfix.nesher.co>. There is no build step: publish this folder as it is, for example with Cloudflare Pages:

```bash
npx wrangler pages deploy site --project-name stikfix
```

`_headers` sets the security headers. Its `no-transform` keeps Cloudflare from adding its statistics script. The page loads nothing from other sites.
