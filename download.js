const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'facebook.com', 'fb.watch', 'twitter.com', 'x.com'];

function checkUrl(value) {
  let u;
  try { u = new URL(value); } catch { throw new Error('Send a valid link'); }
  if (u.protocol !== 'https:' || !HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) throw new Error('Supported: YouTube, TikTok, Instagram, Facebook, X');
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

// Downloads one file at a time to protect server memory
async function download({ sock, m }, input, type) {
  if (!input) throw new Error(type === 'audio' ? 'Type a song name or link' : 'Type a video name or link');
  if (busy) throw new Error('Another download is running. Try again shortly');
  busy = true;
  let dir;
  try {
    const target = /^https?:\/\//i.test(input) ? checkUrl(input) : `ytsearch1:${input}`;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dl-'));
    const format = type === 'audio'
      ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--max-filesize', '20M']
      : ['-f', 'best[height<=480][ext=mp4]/best[height<=480]/best', '--max-filesize', '40M'];
    await run([...format, '-o', path.join(dir, 'file.%(ext)s'), '--', target]);
    const file = (await fs.readdir(dir)).find((f) => f.endsWith(type === 'audio' ? '.mp3' : '.mp4'));
    if (!file) throw new Error('No file. It may be too large');
    const data = await fs.readFile(path.join(dir, file));
    const content = type === 'audio' ? { audio: data, mimetype: 'audio/mpeg' } : { video: data, mimetype: 'video/mp4', caption: 'POWERED BY ADEZ TECH' };
    await sock.sendMessage(m.key.remoteJid, content, { quoted: m });
  } finally {
    busy = false;
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { download, search, checkUrl };
