import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const root = resolve(process.argv[2] ?? 'src');
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = resolve(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (entry.name.endsWith('.ts')) files.push(file);
  }
}
walk(root);
const graph = new Map(files.map(file => [file, []]));
const errors = [];
const moduleOf = file => relative(root, file).split(sep)[0];
function importsOf(file) {
  const imports = [];
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const inspect = node => {
    let specifier;
    let typeOnly = false;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
      typeOnly = node.isTypeOnly || node.importClause?.isTypeOnly;
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) specifier = node.arguments[0];
    if (specifier && ts.isStringLiteral(specifier)) imports.push({ path: specifier.text, typeOnly });
    ts.forEachChild(node, inspect);
  };
  inspect(source);
  return imports;
}
for (const file of files) {
  for (const { path, typeOnly } of importsOf(file)) {
    if (path.startsWith('@earendil-works/pi-tui')) {
      if (moduleOf(file) !== 'terminal' || path !== '@earendil-works/pi-tui') errors.push(`${relative(root, file)} imports Pi TUI outside the terminal presentation module or bypasses its public entry`);
    } else if (/^@earendil-works\/pi-/.test(path) && moduleOf(file) !== 'harness') errors.push(`${relative(root, file)} directly imports Pi execution SDK`);
    if (/^pi-web-access(?:-legacy)?(?:\/|$)/.test(path) && moduleOf(file) !== 'harness') errors.push(`${relative(root, file)} imports pi-web-access outside the harness`);
    if (moduleOf(file) === 'terminal' && /^node:(fs|sqlite|child_process)/.test(path)) errors.push(`${relative(root, file)} bypasses the client transport`);
    if (path.startsWith('.')) {
      const target = resolve(dirname(file), path.replace(/\.js$/, '.ts'));
      const from = moduleOf(file), to = moduleOf(target);
      if (['work', 'harness', 'companion', 'skills', 'terminal'].includes(to) && from !== to && !target.endsWith(`${sep}index.ts`)) errors.push(`${relative(root, file)} bypasses ${to}'s public entry`);
      const frontend = ['client.ts', 'cli.ts', 'terminal'];
      const backend = ['work', 'harness', 'companion', 'skills', 'server.ts'];
      if (frontend.includes(from) && backend.includes(to)) errors.push(`${from} imports backend ${to}; use protocol types and client transport`);
      if (backend.includes(from) && frontend.includes(to)) errors.push(`${from} imports frontend ${to}`);
      if (['protocol.ts', 'preview.ts'].includes(from) && !typeOnly) errors.push(`${from} must not import runtime implementation`);
      if (!typeOnly && graph.has(target)) graph.get(file).push(target);
    }
  }
}
const visited = new Set();
function visit(file, chain = []) {
  if (chain.includes(file)) { errors.push(`cycle: ${[...chain, file].map(x => relative(root, x)).join(' -> ')}`); return; }
  if (visited.has(file)) return;
  visited.add(file);
  for (const target of graph.get(file)) visit(target, [...chain, file]);
}
for (const file of files) visit(file);
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log(`Module boundaries checked (${files.length} source files).`);

// Desktop layers (plain ES modules): the page talks to the backend only through the preload
// bridge, the scene engine knows nothing of the page, and the shell uses only the client transport.
if (!process.argv[2]) {
  const project = resolve(root, '..');
  const rules = {
    web: target => target.startsWith('web/') || ['scene/stage.js', 'scene/crt-screen.js', 'scene/frame-pacing.js', 'dist/preview.js', 'dist/model-limits.js', 'dist/note-limits.js', 'shared/stickers.json'].includes(target),
    scene: target => target.startsWith('scene/'),
    desktop: target => target.startsWith('desktop/') || ['dist/client.js', 'dist/config.js', 'dist/cache.js', 'dist/storage-files.js', 'dist/log.js', 'dist/images.js'].includes(target),
  };
  const jsFiles = [];
  const collect = dir => { for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = resolve(dir, entry.name);
    if (entry.isDirectory()) collect(file); else if (/\.(m?js|cjs)$/.test(entry.name)) jsFiles.push(file);
  } };
  for (const layer of Object.keys(rules)) collect(resolve(project, layer));
  const layerErrors = [];
  for (const file of jsFiles) {
    const from = relative(project, file).split(sep).join('/'), layer = from.split('/')[0];
    for (const { path } of importsOf(file)) {
      if (layer === 'desktop' && (path === 'electron' || path.startsWith('node:'))) continue;
      if (from === 'web/ui/pdf.js' && path === '/pdfjs/build/pdf.min.mjs') continue;
      if (from === 'web/ui/math.js' && path === '/katex/katex.mjs') continue;
      if (from === 'web/ui/results.js' && path === '/syntax/highlight.min.js') continue;
      if (from === 'desktop/netease-api.js' && ['NeteaseCloudMusicApi','NeteaseCloudMusicApi/module/song_url_v1.js','NeteaseCloudMusicApi/util/crypto.js'].includes(path)) continue;
      if (from === 'desktop/qq-login.js' && /^qqmusic-api-enhanced\/module\/login_qr_(create|check)\.js$/.test(path)) continue;
      if (from === 'desktop/preview.js' && path === 'parse5') continue;
      if (from === 'desktop/main.js' && path === 'electron-updater') continue;
      if (layer === 'scene' && (path === 'three' || path.startsWith('three/'))) continue;
      const target = path.startsWith('.') ? relative(project, resolve(dirname(file), path)).split(sep).join('/') : path;
      if (!rules[layer](target)) layerErrors.push(`${from} imports ${target}`);
    }
  }
  if (layerErrors.length) { console.error(layerErrors.join('\n')); process.exitCode = 1; }
  else console.log(`Desktop layers checked (${jsFiles.length} files).`);
}
