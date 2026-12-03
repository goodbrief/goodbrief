import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const agents = ['*', 'GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended'];
  const rules = agents.map(agent => `User-agent: ${agent}\nAllow: /\n`).join('\n');
  return new Response(`${rules}\nSitemap: ${new URL('/sitemap-index.xml', site)}\n`);
};
