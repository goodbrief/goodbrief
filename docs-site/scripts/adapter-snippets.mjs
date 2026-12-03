import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const pages = {
  classifieds: [
    'api/src/adapters/examples/classifieds/parse.ts',
    'api/src/adapters/examples/classifieds/worker.ts',
    'api/src/adapters/examples/classifieds/index.ts',
    'src/adapters/examples/classifieds/index.tsx',
  ],
  reference: ['api/src/adapters/types.ts', 'src/adapters/types.ts'],
};

for (const [slug, sources] of Object.entries(pages)) {
  const page = new URL(`docs-site/src/content/docs/adapters/${slug}.md`, root);
  const previous = await readFile(page, 'utf8');
  let updated = previous;
  for (const source of sources) {
    const start = `<!-- source: ${source} -->\n`;
    const end = '<!-- /source -->';
    const before = updated.indexOf(start);
    const after = updated.indexOf(end, before + start.length);
    if (before < 0 || after < 0 || updated.indexOf(start, before + 1) !== -1) {
      throw new Error(`Expected one snippet for ${source} in ${slug}.md`);
    }
    const language = source.endsWith('.tsx') ? 'tsx' : 'ts';
    const code = await readFile(new URL(source, root), 'utf8');
    const snippet = ['`' + source + '`', '', '```' + language, code.trimEnd(), '```'].join('\n');
    updated = updated.slice(0, before + start.length) + '\n' + snippet + '\n\n' + updated.slice(after);
  }
  if (updated !== previous) {
    if (process.argv.includes('--check')) throw new Error(`Stale ${slug}.md. Run npm run generate:adapter-snippets.`);
    await writeFile(page, updated);
  }
  console.log(`${slug}.md matches ${sources.length} source files.`);
}
