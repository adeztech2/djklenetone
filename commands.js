const { num, ids, groupInfo } = require('./lib');
const metaAI = require('./meta');
const { download, search } = require('./download');
const extra = require('./extra');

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
  GROUP: ['addmetaai', 'removemetaai', 'add', 'kick', 'promote', 'demote', 'mute', 'unmute', 'link', 'revoke', 'tagall', 'hidetag', 'listonline', 'groupinfo', 'del'],
  DOWNLOAD: ['play', 'video', 'yts', 'download'],
  TOOLS: ['sticker', 'toimg', 'calc', 'jid', 'time', 'dice', 'flip'],
};

const menu = async ({ sock, m, prefix }, full) => {
  const body = full
    ? Object.entries(GROUPS).map(([t, l]) => table(t, l.map((c) => prefix + c))).join('\n\n')
    : table('MENU', Object.keys(GROUPS).map((t) => t.toLowerCase())) + `\n\nSend ${prefix}fullmenu for all commands`;
  await sock.sendMessage(m.key.remoteJid, { text: `⚡ *ADEZ NEXUS* ⚡\nOwner: Arnold Adez\n\n${body}\n\nChannel: https://whatsapp.com/channel/0029Vb8N0xYLikgHxdGh790m\n_POWERED BY ADEZ TECH_` }, { quoted: m });
};

const commands = {
  ...extra,
  menu: (c) => menu(c, false),
  fullmenu: (c) => menu(c, true),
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

module.exports = { commands, trackPresence };
