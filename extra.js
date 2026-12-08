const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { num, groupInfo } = require('./lib');

const ctx = (m) => m.message?.extendedTextMessage?.contextInfo || {};

async function admin({ sock, m, isOwner }, needBot = true) {
  const g = await groupInfo(sock, m);
  if (!isOwner && !g.senderAdmin) throw new Error('Only group admins or the owner');
  if (needBot && !g.botAdmin) throw new Error('Make the bot a group admin first');
  return g;
}

async function member(c, action, jid) {
  const g = await admin(c);
  if (!jid) throw new Error(action === 'add' ? 'Type the number with country code' : 'Reply to or mention the member');
  if (action === 'demote' && num(jid) === c.owner) throw new Error('I will not demote the owner');
  const [r] = await c.sock.groupParticipantsUpdate(g.jid, [jid], action);
  if (String(r?.status) !== '200') throw new Error(`WhatsApp refused (status ${r?.status})`);
  return ['Done ✅'];
}
const picked = (m) => ctx(m).mentionedJid?.[0] || ctx(m).participant;

const setting = (value, label) => async (c) => {
  const g = await admin(c);
  await c.sock.groupSettingUpdate(g.jid, value);
  return [label];
};

function calc({ args }) {
  const e = args.join('');
  if (!e || e.length > 100 || !/^[\d+\-*/().%]+$/.test(e) || e.includes('**')) throw new Error('Example: .calc (5+3)*2');
  let v;
  try { v = Function(`"use strict";return (${e})`)(); } catch { throw new Error('Invalid sum'); }
  if (!Number.isFinite(v)) throw new Error('Invalid sum');
  return [`${e} = ${v}`];
}

const ffmpeg = (args) => new Promise((ok, no) => execFile('ffmpeg', ['-y', '-loglevel', 'error', ...args], { timeout: 60000 }, (e) => (e ? no(new Error('Could not convert that file')) : ok())));

// Converts a replied (or captioned) image/video to a sticker, or a sticker to an image
async function convert({ sock, m }, toSticker) {
  const msg = ctx(m).quotedMessage || m.message;
  const type = toSticker ? ['imageMessage', 'videoMessage'].find((t) => msg?.[t]) : msg?.stickerMessage && 'stickerMessage';
  if (!type) throw new Error(toSticker ? 'Reply to an image or short video' : 'Reply to a sticker');
  if (Number(msg[type].fileLength || 0) > 10 * 1024 * 1024) throw new Error('File is too large');
  const { downloadContentFromMessage } = await import('@whiskeysockets/baileys');
  const parts = [];
  for await (const chunk of await downloadContentFromMessage(msg[type], type.replace('Message', ''))) parts.push(chunk);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-'));
  try {
    const input = path.join(dir, 'in');
    const out = path.join(dir, toSticker ? 'out.webp' : 'out.png');
    await fs.writeFile(input, Buffer.concat(parts));
    const scale = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:-1:-1:color=#00000000';
    await ffmpeg(toSticker ? ['-i', input, '-t', '6', '-vf', `fps=12,${scale}`, '-c:v', 'libwebp', '-loop', '0', '-an', out] : ['-i', input, '-frames:v', '1', out]);
    const data = await fs.readFile(out);
    await sock.sendMessage(m.key.remoteJid, toSticker ? { sticker: data } : { image: data }, { quoted: m });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const uptime = () => { const s = Math.floor(process.uptime()); return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`; };

module.exports = {
  add: (c) => { const n = c.args.join('').replace(/\D/g, ''); return member(c, 'add', n.length >= 8 ? `${n}@s.whatsapp.net` : null); },
  promote: (c) => member(c, 'promote', picked(c.m)),
  demote: (c) => member(c, 'demote', picked(c.m)),
  mute: setting('announcement', 'Group closed 🔇'),
  unmute: setting('not_announcement', 'Group opened 🔊'),
  link: async (c) => { const g = await admin(c); return [`https://chat.whatsapp.com/${await c.sock.groupInviteCode(g.jid)}`]; },
  revoke: async (c) => { const g = await admin(c); await c.sock.groupRevokeInvite(g.jid); return ['Group link reset ✅']; },
  hidetag: async (c) => {
    const g = await admin(c, false);
    await c.sock.sendMessage(g.jid, { text: c.args.join(' ') || 'Attention', mentions: g.meta.participants.map((p) => p.id) });
  },
  groupinfo: async ({ sock, m }) => { const g = await groupInfo(sock, m); return [g.meta.subject, `Members: ${g.meta.participants.length}`, `Admins: ${g.meta.participants.filter((p) => p.admin).length}`]; },
  del: async (c) => {
    const i = ctx(c.m);
    if (!i.stanzaId) throw new Error('Reply to the message to delete');
    const mine = [c.sock.user.id, c.sock.user.lid].filter(Boolean).map(num).includes(num(i.participant));
    if (c.m.key.remoteJid.endsWith('@g.us')) await admin(c, !mine);
    else if (!c.isOwner || !mine) throw new Error('I can only delete my own messages here');
    await c.sock.sendMessage(c.m.key.remoteJid, { delete: { remoteJid: c.m.key.remoteJid, id: i.stanzaId, participant: i.participant, fromMe: mine } });
  },
  sticker: (c) => convert(c, true),
  toimg: (c) => convert(c, false),
  calc,
  alive: () => ['DJ KLINETON.v.1 is online ✅', `Uptime: ${uptime()}`],
  runtime: () => [uptime()],
  owner: ({ owner }) => ['Owner: Arnold Adez', `wa.me/${owner}`],
  jid: ({ m }) => [m.key.remoteJid],
  time: () => [new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' })],
  dice: () => [`🎲 ${1 + Math.floor(Math.random() * 6)}`],
  flip: () => [Math.random() < 0.5 ? 'Heads' : 'Tails'],
};
