const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

// Sites each download command accepts (a link is checked before yt-dlp runs)
const SITES = {
  youtube: ['youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com'],
  facebook: ['facebook.com', 'fb.watch', 'fb.com'],
  twitter: ['twitter.com', 'x.com'],
  soundcloud: ['soundcloud.com', 'on.soundcloud.com'],
  bilibili: ['bilibili.com', 'b23.tv'],
  douyin: ['douyin.com', 'iesdouyin.com'],
  pinterest: ['pinterest.com', 'pin.it'],
  threads: ['threads.net', 'threads.com'],
  reddit: ['reddit.com', 'redd.it'],
  vimeo: ['vimeo.com'],
};
const ALL = Object.values(SITES).flat();

function checkUrl(value, site) {
  const hosts = site ? SITES[site] : ALL;
  let u;
  try { u = new URL(value); } catch { throw new Error('Send a valid link'); }
  if (u.protocol !== 'https:' || !hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    throw new Error(site ? `Send a ${site} link` : 'Supported: YouTube, TikTok, Instagram, Facebook, X, SoundCloud, Pinterest, Threads, Reddit, Vimeo, Bilibili, Douyin');
  }
  return u.href;
}

const run = (args) => new Promise((resolve, reject) => {
  execFile('yt-dlp', ['--js-runtimes', 'node', '--no-playlist', '--no-warnings', ...args], { timeout: 180000, maxBuffer: 5 * 1024 * 1024 }, (err, out, stderr) => {
    if (!err) return resolve(out);
    console.error('yt-dlp:', String(stderr || err.message).slice(-500));
    reject(new Error('Download failed. Try another link or song'));
  });
});

async function search(query, count = 5) {
  const out = await run(['--flat-playlist', '--print', '%(title)s\t%(duration_string)s\t%(id)s', '--', `ytsearch${count}:${query}`]);
  return out.trim().split('\n').filter(Boolean).map((line) => {
    const [title, duration, id] = line.split('\t');
    return { title, duration, url: `https://www.youtube.com/watch?v=${id}` };
  });
}

let busy = false;
const lock = async (fn) => {
  if (busy) throw new Error('Another download is running. Try again shortly');
  busy = true;
  try { return await fn(); } finally { busy = false; }
};

const IMAGES = ['.jpg', '.jpeg', '.png', '.webp'];

// Downloads with yt-dlp, one at a time to protect server memory.
// site: restrict links to one site; searchOk: plain words search YouTube
async function download({ sock, m }, input, type, { site, searchOk = false } = {}) {
  if (!input) throw new Error(searchOk ? 'Type a name or link' : 'Send a link');
  return lock(async () => {
    let dir;
    try {
      let target;
      if (/^https?:\/\//i.test(input)) target = checkUrl(input, site);
      else if (searchOk) target = `ytsearch1:${input}`;
      else throw new Error('Send a link');
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dl-'));
      const format = type === 'audio'
        ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--max-filesize', '20M']
        : ['-f', 'best[height<=480][ext=mp4]/best[height<=480]/best', '--max-filesize', '40M'];
      await run([...format, '-o', path.join(dir, 'file.%(ext)s'), '--', target]);
      const file = (await fs.readdir(dir))[0];
      if (!file) throw new Error('No file. It may be too large');
      const data = await fs.readFile(path.join(dir, file));
      const ext = path.extname(file).toLowerCase();
      let content;
      if (ext === '.mp3') content = { audio: data, mimetype: 'audio/mpeg' };
      else if (ext === '.mp4') content = { video: data, mimetype: 'video/mp4', caption: 'POWERED BY DJ KLINETON' };
      else if (IMAGES.includes(ext)) content = { image: data, caption: 'POWERED BY DJ KLINETON' };
      else content = { document: data, mimetype: 'application/octet-stream', fileName: file };
      await sock.sendMessage(m.key.remoteJid, content, { quoted: m });
    } finally {
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// Fetches a small file from a fixed host, refusing anything bigger than max bytes
async function fetchLimited(url, max) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Not found (${res.status})`);
  if (Number(res.headers.get('content-length') || 0) > max) throw new Error('File is too large');
  const parts = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw new Error('File is too large');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function sendDocument({ sock, m }, data, fileName, mimetype) {
  await sock.sendMessage(m.key.remoteJid, { document: data, fileName, mimetype }, { quoted: m });
}

async function gitclone(c, link) {
  const hit = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(link || '');
  if (!hit) throw new Error('Example: .gitclone https://github.com/user/repo');
  const [, owner, repo] = hit;
  const data = await fetchLimited(`https://codeload.github.com/${owner}/${repo}/zip/HEAD`, 40 * 1024 * 1024);
  await sendDocument(c, data, `${repo}.zip`, 'application/zip');
}

async function npmdl(c, name) {
  if (!/^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(name || '')) throw new Error('Example: .npmdl express');
  const info = JSON.parse((await fetchLimited(`https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`, 1024 * 1024)).toString());
  const tarball = info?.dist?.tarball;
  if (!tarball || !tarball.startsWith('https://registry.npmjs.org/')) throw new Error('Package not found');
  const data = await fetchLimited(tarball, 20 * 1024 * 1024);
  await sendDocument(c, data, `${name.replace(/[@/]/g, '_')}-${info.version}.tgz`, 'application/gzip');
}

module.exports = { download, search, checkUrl, gitclone, npmdl };
