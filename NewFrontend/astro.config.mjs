import { defineConfig } from 'astro/config';

// To host under a sub-path (e.g. GitHub Pages), pass --site and --base to
// `astro build`; all asset links respect the base.
export default defineConfig({
  site: 'https://agent-sandboxx.vercel.app',
  output: 'static',
});
