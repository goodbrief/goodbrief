import { getCollection } from 'astro:content';
import type { APIRoute } from 'astro';

export function getStaticPaths() {
  return ['llms', 'llms-full'].map(corpus => ({ params: { corpus } }));
}

export const GET: APIRoute = async ({ params, site }) => {
  const pages = (await getCollection('docs')).filter(page => !page.data.draft)
    .sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const full = params.corpus === 'llms-full';
  const sections = pages.map(({ id, data, body }) => {
    const slug = id.replace(/(^|\/)index$/, '');
    const url = new URL(slug ? '/' + slug.replace(/\/$/, '') + '/' : '/', site);
    const link = `[${data.title}](${url})`;
    if (!full) return `- ${link} — ${data.description}`;
    const markdown = (body ?? '').replace(/<!--[^]*?-->/g, '')
      .replace(/\]\((\/[^)\s]*)\)/g, (_, path: string) => `](${new URL(path, site)})`);
    return `## ${link}\n\n${data.answer ?? data.description}\n\n${markdown.trim()}`;
  });
  return new Response('# GoodBrief documentation\n\n' + sections.join(full ? '\n\n' : '\n') + '\n');
};
