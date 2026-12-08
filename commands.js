const fs = require('fs');
const path = require('path');
const { num, ids, groupInfo } = require('./lib');
const metaAI = require('./meta');
const { download, search } = require('./download');
const extra = require('./extra');
const more = require('./more');
const { sendWithButtons } = require('./buttons');

const presence = new Map();

async function adminGroup({ sock, m, isOwner }, needBot) {
  const g = await groupInfo(sock, m);
  if (!isOwner && !g.senderAdmin) throw new Error('Only group admins or the owner');
  if (needBot && !g.botAdmin) throw new Error('Make the bot a group admin first');
  return g;
}

const table = (title, list) => [`╭────「 ${title} 」───┈⊷`, '│◦➛╭───────────────', ...list.map((c, i) => `│◦➛ ${i + 1}. ${c}`), '│◦➛╰─────────────', '╰──────────────┈⊷'].join('\n');

const GROUPS = {
  GENERAL: ['menu', 'fullmenu', 'ping', 'alive', 'runtime', 'owner'],
  GROUP: ['addmetaai', 'removemetaai', 'add', 'kick', 'promote', 'demote', 'mute', 'unmute', 'close', 'open', 'link', 'revoke', 'tagall', 'hidetag', 'listonline', 'groupinfo', 'groupname', 'gcdesc', 'del', 'poll', 'disap1', 'disap7', 'disap90', 'disapoff', 'approveall', 'rejectall', 'creategc'],
  DOWNLOAD: ['play', 'video', 'yts', 'download', 'ytmp3', 'ytmp4', 'tiktok', 'tikaudio', 'igdl', 'fbdl', 'twtdl', 'soundcloud', 'bilibili', 'douyin', 'pinterest', 'threads', 'reddit', 'vimeo', 'aio', 'gitclone', 'npmdl'],
  TOOLS: ['sticker', 'toimg', 'calc', 'jid', 'time', 'dice', 'flip', 'password', 'base64', 'unbase64', 'sha256', 'reverse', 'upper', 'lower', 'length', 'random', 'pick'],
  OWNER: ['restart', 'stats', 'mode', 'block', 'unblock', 'join', 'leave', 'setbio'],
};

const FOOTER = '> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐀𝐃𝐄𝐙 𝐓𝐄𝐂𝐇';

function greeting() {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', hourCycle: 'h23' }));
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 17) return 'Good afternoon';
  if (h >= 17 && h < 21) return 'Good evening';
  return 'Good night';
}

const menuButtons = (prefix) => [['📜 Full Menu', `${prefix}fullmenu`], ['👥 Group', `${prefix}groupmenu`], ['🎬 Download', `${prefix}downloadmenu`], ['🔧 Tools', `${prefix}toolsmenu`], ['🏓 Ping', `${prefix}ping`]];

// view: 'menu' (categories), 'full' (every table) or a category name
async function menu({ sock, m, prefix, mode }, view) {
  const user = m.key.fromMe ? sock.user.id : m.key.participant || m.key.remoteJid;
  const total = Object.values(GROUPS).flat().length;
  const head = ['╭─❏ 「 Mᴇɴᴜ 」', '│', `│ ${greeting()}, @${num(user)}`, '│', '│ Bot: DJ KLINETON.v.1', '│ Owner: Arnold Adez', `│ Prefix: ${prefix}`, `│ Mode: ${mode}`, `│ Commands: ${total}`, '╰───────────────'].join('\n');
  const tableOf = (t) => table(t, GROUPS[t].map((c) => prefix + c));
  let body;
  if (view === 'menu') body = table('CATEGORIES', [...Object.keys(GROUPS).map((t) => `${prefix}${t.toLowerCase()}menu`), `${prefix}fullmenu`]);
  else if (view === 'full') body = Object.keys(GROUPS).map(tableOf).join('\n\n');
  else body = tableOf(view);
  const text = `${head}\n\n${body}\n${FOOTER}`;
  const mentions = [`${num(user)}@${user.split('@')[1]}`];
  const quoted = { quoted: m };
  if (view === 'menu') {
    await sendWithButtons(sock, m.key.remoteJid, { image: fs.readFileSync(path.join(__dirname, 'bot.jpg')), text, mentions, quoted: m, buttons: menuButtons(prefix) });
  } else {
    await sock.sendMessage(m.key.remoteJid, { text, mentions }, quoted);
  }
}

const commands = {
  ...extra,
  ...more,
  menu: (c) => menu(c, 'menu'),
  fullmenu: (c) => menu(c, 'full'),
  ...Object.fromEntries(Object.keys(GROUPS).map((t) => [`${t.toLowerCase()}menu`, (c) => menu(c, t)])),
  ping: ({ m }) => [`Pong! ${Math.max(0, Date.now() - Number(m.messageTimestamp) * 1000)} ms`],
  addmetaai: (c) => metaAI(c, 'add'),
  removemetaai: (c) => metaAI(c, 'remove'),
  // Handles ".addmetaai", ". addmetaai or remove" and ".meta remove"
  meta: (c) => metaAI(c, /remove/i.test(c.args[0] || '') ? 'remove' : 'add'),
  kick: async (c) => {
    const g = await adminGroup(c, true);
    const info = c.m.message?.extendedTextMessage?.contextInfo || {};
    const who = info.mentionedJid?.[0] || info.participant;
    if (!who) throw new Error('Reply to or mention the member');
    const protectedIds = [c.sock.user.id, c.sock.user.lid, c.owner].filter(Boolean).map(num);
    const member = g.meta.participants.find((p) => ids(p).includes(num(who)));
    if ((member ? ids(member) : [num(who)]).some((i) => protectedIds.includes(i))) throw new Error('I will not kick the owner or myself');
    const [r] = await c.sock.groupParticipantsUpdate(g.jid, [who], 'remove');
    if (String(r?.status) !== '200') throw new Error(`WhatsApp refused (status ${r?.status})`);
    return ['Removed ✅'];
  },
  tagall: async (c) => {
    const g = await adminGroup(c, false);
    const mentions = g.meta.participants.map((p) => p.id);
    await c.sock.sendMessage(g.jid, { text: [c.args.join(' ') || 'Attention everyone', ...mentions.map((j) => `@${num(j)}`)].join('\n'), mentions });
  },
  listonline: async (c) => {
    const g = await adminGroup(c, false);
    presence.delete(g.jid);
    await c.sock.presenceSubscribe(g.jid);
    for (const p of g.meta.participants.slice(0, 100)) await c.sock.presenceSubscribe(p.id).catch(() => {});
    await new Promise((r) => setTimeout(r, c.wait ?? 8000));
    const online = [...(presence.get(g.jid) || [])];
    if (!online.length) return ['No members detected online', 'Privacy settings can hide status'];
    await c.sock.sendMessage(g.jid, { text: ['*Online now*', ...online.map((j) => `• @${num(j)}`)].join('\n'), mentions: online });
  },
  yts: async ({ args }) => {
    if (!args.length) throw new Error('Type what to search');
    return (await search(args.join(' '))).map((v, i) => `${i + 1}. ${v.title} (${v.duration})\n${v.url}`);
  },
  play: (c) => download(c, c.args.join(' '), 'audio'),
  video: (c) => download(c, c.args.join(' '), 'video'),
  download: (c) => download(c, c.args.join(' '), 'video'),
};

function trackPresence(sock) {
  sock.ev.on('presence.update', ({ id, presences }) => {
    if (!id.endsWith('@g.us')) return;
    const set = presence.get(id) || new Set();
    for (const [who, p] of Object.entries(presences)) {
      if (['available', 'composing', 'recording'].includes(p.lastKnownPresence)) set.add(who);
    }
    presence.set(id, set);
  });
}

module.exports = { commands, trackPresence, menuButtons };
