import { randomUUID } from 'node:crypto';
import { createReadStream, watch } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { net, webContents } from 'electron';
import { parse } from 'parse5';

const openViews = new Map();
const editor = new URL('./preview-annotation.js', import.meta.url);
const scrollbarStyle = new URL('../web/design/scrollbars.css', import.meta.url);
const assets = new Set('.css .js .mjs .png .jpg .jpeg .gif .webp .svg .ico .woff .woff2 .ttf .avif'.split(' '));
const mediaTypes = { '.mp4':'video/mp4', '.webm':'video/webm', '.mov':'video/quicktime', '.ogv':'video/ogg', '.mp3':'audio/mpeg', '.wav':'audio/wav', '.m4a':'audio/mp4', '.flac':'audio/flac', '.ogg':'audio/ogg', '.opus':'audio/ogg', '.aac':'audio/aac', '.pdf':'application/pdf' };
const policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors miku://app";
const inside = (base, file) => { const part = relative(base, file); return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part); };
const pathKey = (root, file) => '/' + relative(root,file).split(sep).map(encodeURIComponent).join('/');

async function resultLocation(request, taskId, selected, runId) {
  if (typeof selected !== 'string' || !selected || selected.includes('\0')) throw Error('文件路径无效');
  if (taskId == null) {
    if (!isAbsolute(selected)) throw Error('请提供文件的绝对路径');
    return { entry:resolve(selected), changes:[] };
  }
  const route = '/tasks/' + encodeURIComponent(taskId);
  const { session, run: latest } = await request(route);
  const run = runId && runId !== latest.id ? await request('/runs/' + encodeURIComponent(runId)) : latest;
  if (run.sessionId !== session.id) throw Error('文件与任务不匹配');
  const isWebPage = /\.html?$/i.test(selected);
  const changes = run.files?.includes(selected) && !isWebPage ? [] : (await request(route + '/steps')).changes;
  if (!run.files?.includes(selected) && !changes.some(c => c.path === selected)) throw Error('该文件不在任务成果中');
  const entry = resolve(session.cwd, selected);
  const root = inside(session.cwd, entry) ? session.cwd : dirname(entry);
  return {session, root, entry, changes};
}

async function existingLocation({root,entry}) {
  try {
    const actualRoot = root ? await realpath(root) : undefined;
    const actual = await realpath(entry);
    if ((root && relative(resolve(actualRoot,relative(root,entry)),actual)) || !(await stat(actual)).isFile()) {
      throw Error('成果路径已变化：' + entry);
    }
    return { actual, actualRoot:actualRoot ?? dirname(actual) };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw Error('文件不存在：' + entry);
    throw error;
  }
}

export async function resultOpenPath(request, taskId, selected, runId, { original = false } = {}) {
  const location = await resultLocation(request,taskId,selected,runId);
  return original ? location.entry : (await existingLocation(location)).actual;
}

export async function openPreview(owner, request, taskId, selected, runId) {
  const location = await resultLocation(request,taskId,selected,runId);
  const { actual, actualRoot } = await existingLocation(location);
  const { session, changes, root = actualRoot } = location;
  const entry = session ? location.entry : actual;
  const host = 'result-' + randomUUID(), key = pathKey(root,entry);
  const files = new Map([[key,actual]]);
  for (const change of changes) {
    const file = resolve(session.cwd, change.path);
    if (inside(root,file) && (assets.has(extname(file).toLowerCase()) || extname(file).toLowerCase() === '.json')) files.set(pathKey(root,file),resolve(actualRoot,relative(root,file)));
  }
  const view = { owner, root:actualRoot, files, watchers:new Map(), timer:0 };
  openViews.set(host,view);
  watchFiles(host,view);
  return 'miku://' + host + key;
}

// The files a preview shows are watched through their folders (a writer may replace a file),
// and the page that opened the preview hears when one changes.
function watchFiles(host,view) {
  const changed = () => {
    clearTimeout(view.timer);
    view.timer = setTimeout(() => { const page = webContents.fromId(view.owner); if (page && !page.isDestroyed()) page.send('preview:changed',host); },250);
  };
  for (const file of view.files.values()) {
    const folder = dirname(file);
    if (view.watchers.has(folder)) continue;
    try {
      const watcher = watch(folder,(_event,name) => { if (!name || [...view.files.values()].includes(resolve(folder,String(name)))) changed(); });
      watcher.on('error',() => {});
      view.watchers.set(folder,watcher);
    } catch { /* A folder that cannot be watched is refreshed by hand. */ }
  }
}
function forget(host) {
  const view = openViews.get(host);
  if (!view) return;
  clearTimeout(view.timer);
  for (const watcher of view.watchers.values()) watcher.close();
  openViews.delete(host);
}

export function closePreview(target) {
  if (typeof target === 'string') forget(new URL(target).hostname);
  else for (const [host, view] of openViews) if (view.owner === target) forget(host);
}

// Grant only local resources referenced by the document or its stylesheets.
function allowResource(view, base, raw) {
  if (!raw || raw.startsWith('#')) return;
  try {
    const url = new URL(raw,base);
    if (url.protocol !== base.protocol || url.host !== base.host) return;
    const file = resolve(view.root,'.' + decodeURIComponent(url.pathname));
    if (inside(view.root,file) && assets.has(extname(file).toLowerCase())) view.files.set(url.pathname,file);
  } catch { /* invalid resource URL */ }
}
function cssResources(view,url,css) {
  for (const match of css.matchAll(/url\(\s*['"]?([^)'"]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/gi)) allowResource(view,url,(match[1] || match[2]).trim());
}
function htmlResources(view,url,html) {
  const visit = node => {
    const attr = Object.fromEntries((node.attrs || []).map(a=>[a.name,a.value]));
    if (node.tagName === 'link' && /\b(stylesheet|icon|modulepreload)\b/i.test(attr.rel)) allowResource(view,url,attr.href);
    if (['img','script','source'].includes(node.tagName)) allowResource(view,url,attr.src);
    if (attr.srcset && ['img','source'].includes(node.tagName)) {
      for (const candidate of attr.srcset.split(',')) allowResource(view,url,candidate.trim().split(/\s+/)[0]);
    }
    if (attr.style) cssResources(view,url,attr.style);
    if (node.tagName === 'style') cssResources(view,url,(node.childNodes || []).map(n=>n.value || '').join(''));
    for (const child of node.childNodes || []) visit(child);
  };
  visit(parse(html));
}

export async function serveRange(file,request,headers = new Headers()) {
  const {size} = await stat(file);
  headers.set('Content-Type',mediaTypes[extname(file).toLowerCase()]);
  headers.set('Accept-Ranges','bytes');
  const range = request.headers.get('range');
  let start = 0, end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0,size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end,Number(match[2])) : end;
    } else start = size;
    if (start >= size || start > end) { headers.set('Content-Range','bytes */' + size); return new Response(null,{status:416,headers}); }
    headers.set('Content-Range',`bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length',String(end - start + 1));
  const body = size && request.method !== 'HEAD' ? Readable.toWeb(createReadStream(file,{start,end,signal:request.signal})) : null;
  return new Response(body,{headers,status:range ? 206 : 200});
}

export async function servePreview(request) {
  const url = new URL(request.url), view = openViews.get(url.hostname);
  if (!view) return new Response('预览已关闭', { status:404 });
  const headers = new Headers({'Cache-Control':'no-store','Access-Control-Allow-Origin':'miku://app','X-Content-Type-Options':'nosniff','Content-Security-Policy':policy});
  try {
    if (url.pathname === '/.miku-annotation.js') return new Response(await readFile(editor),{headers:{'Content-Type':'text/javascript'}});
    const file = view.files.get(url.pathname);
    if (!file) return new Response('此文件不在任务成果中',{status:403});
    if (relative(file,await realpath(file))) return new Response('成果路径已变化',{status:403});
    const ext = extname(file).toLowerCase();
    if (mediaTypes[ext]) return await serveRange(file,request,headers);
    if (ext === '.html' || ext === '.htm') {
      const html = await readFile(file,'utf8');
      htmlResources(view,url,html); watchFiles(url.hostname,view);
      const head = html.match(/^(\s*<!doctype[^>]*>)/i)?.[0] ?? '';
      headers.set('Content-Type','text/html; charset=utf-8');
      if (url.searchParams.has('thumbnail')) return new Response(html,{headers});
      const scrollbars = await readFile(scrollbarStyle, 'utf8');
      return new Response(head + `<style>${scrollbars}</style><script src="/.miku-annotation.js"></script>` + html.slice(head.length),{headers});
    }
    if (ext === '.css') {
      const css = await readFile(file,'utf8'); cssResources(view,url,css); watchFiles(url.hostname,view);
      headers.set('Content-Type','text/css; charset=utf-8'); return new Response(css,{headers});
    }
    const response = await net.fetch(pathToFileURL(file).href);
    headers.set('Content-Type',response.headers.get('Content-Type') || 'application/octet-stream');
    return new Response(response.body,{headers,status:response.status});
  } catch { return new Response('无法读取成果文件',{status:404}); }
}
