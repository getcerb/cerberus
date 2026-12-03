import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Share-image tags need an absolute address, so they are only written when the build knows the site's URL. */
function shareTags(siteUrl: string | undefined): Plugin {
  return {
    name: 'share-tags',
    transformIndexHtml(html) {
      const url = siteUrl?.trim().replace(/\/+$/, '');
      if (!url || !/^https:\/\//.test(url)) return html;
      const tags = [
        `<meta property="og:url" content="${url}/" />`,
        `<meta property="og:image" content="${url}/og.png" />`,
        '<meta property="og:image:width" content="1200" />',
        '<meta property="og:image:height" content="630" />',
        `<meta name="twitter:image" content="${url}/og.png" />`,
      ].join('\n    ');
      return html.replace('</head>', `  ${tags}\n  </head>`);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), shareTags(loadEnv(mode, process.cwd(), 'VITE_').VITE_SITE_URL)],
  build: { target: 'es2022', sourcemap: false },
  server: { port: 5174, strictPort: false },
}));
