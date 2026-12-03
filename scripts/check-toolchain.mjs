import { execFileSync } from 'node:child_process';

// Bundled npm comes from the same reviewed Node distribution; never install
// npm@latest or silently accept a different verifier on a credentialed runner.
if (process.versions.node !== '24.22.3') throw new Error('Expected pinned Node 24.22.3');
const npm = execFileSync('npm', ['--version'], {encoding:'utf8'}).trim();
if (npm !== '11.19.1') throw new Error('Expected Node-bundled npm 11.19.1');
console.log('Pinned Node 24.22.3 / npm 11.19.1 verified');
