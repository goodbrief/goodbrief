import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const group = (label, directory, intro = []) => ({
  label, items: [...intro, { autogenerate: { directory } }], collapsed: true,
});

export default defineConfig({
  site: process.env.DOCS_SITE_URL || 'https://docs.goodbrief.co',
  trailingSlash: 'always',
  integrations: [starlight({
    title: 'GoodBrief',
    favicon: '/favicon.svg',
    components: {
      Head: './src/components/Head.astro', PageTitle: './src/components/AnswerTitle.astro',
      Footer: './src/components/Footer.astro',
    },
    sidebar: [
      { label: 'Getting started', items: [
        { label: 'Overview', link: '/' }, 'start/first-source', 'start/first-briefing',
        'concepts/pipeline', 'concepts/library', 'concepts/schedules',
      ] },
      { label: 'Workflows', items: [
        'workflows', group('Catalog', 'workflows/catalog', ['workflows/catalog']),
        'workflows/build-your-own', group('Cookbook', 'workflows/cookbook', ['workflows/cookbook']),
      ] },
      { label: 'MCP', items: ['mcp', 'mcp/connect', group('Client guides', 'mcp/connect'),
        'mcp/scopes', 'mcp/recipes', 'mcp/troubleshooting', 'reference/limits', 'reference/api-and-records',
        'mcp/tools', 'mcp/recap-tools', 'mcp/settings-mapping', group('Tool schemas', 'mcp/tools')] },
      group('Sources', 'sources', ['sources']),
      { label: 'Adapters', items: ['adapters', 'adapters/definitions', 'adapters/authoring', 'adapters/car-bulletin', 'adapters/helpers', 'adapters/classifieds', 'adapters/reference'] },
      group('Processing', 'processing'), group('Delivery', 'delivery'),
      { label: 'Personalization', collapsed: true, items: [
        'personalization/recap-customization', 'personalization/editorial-controls', 'personalization/byok', 'personalization/workspace',
      ] }, group('Operations', 'operations'), group('Self-hosting', 'self-host'),
      { label: 'Philosophy and decisions', items: [
        'philosophy', group('Design decisions', 'decisions', ['decisions']), 'contributing/issues',
      ] },
      group('Compare', 'compare', ['compare']), { label: 'Security', items: ['security'] },
      { label: 'Changelog', items: ['changelog'] },
    ],
  })],
});
