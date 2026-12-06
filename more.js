const crypto = require('crypto');
const { num, groupInfo } = require('./lib');
const extra = require('./extra');
const { download, gitclone, npmdl } = require('./download');

const ctx = (m) => m.message?.extendedTextMessage?.contextInfo || {};
const text = (c) => c.args.join(' ').trim();
const ownerOnly = (c) => { if (!c.isOwner) throw new Error('Owner only'); };

async function admin({ sock, m, isOwner }, needBot = true) {
  const g = await groupInfo(sock, m);
  if (!isOwner && !g.senderAdmin) throw new Error('Only group admins or the owner');
  if (needBot && !g.botAdmin) throw new Error('Make the bot a group admin first');
  return g;
}

const link = (site, type) => (c) => download(c, text(c), type, { site });
const target = (c) => {
  const info = ctx(c.m);
  const n = c.args.join('').replace(/\D/g, '');
  return info.mentionedJid?.[0] || info.participant || (n.length >= 8 ? `${n}@s.whatsapp.net` : null);
};
const disappearing = (seconds, label) => async (c) => { const g = await admin(c); await c.sock.groupToggleEphemeral(g.jid, seconds); return [label]; };
const requests = (action) => async (c) => {
  const g = await admin(c);
  const list = await c.sock.groupRequestParticipantsList(g.jid);
  if (!list.length) return ['No pending requests'];
  await c.sock.groupRequestParticipantsUpdate(g.jid, list.map((p) => p.jid || p.phone_number), action);
  return [`${action === 'approve' ? 'Approved' : 'Rejected'} ${list.length} request(s) ✅`];
};

module.exports = {
  // Downloads
  ytmp3: (c) => download(c, text(c), 'audio', { site: 'youtube', searchOk: true }),
  ytmp4: (c) => download(c, text(c), 'video', { site: 'youtube', searchOk: true }),
  tiktok: link('tiktok', 'video'),
  tikaudio: link('tiktok', 'audio'),
  igdl: link('instagram', 'video'),
  fbdl: link('facebook', 'video'),
  twtdl: link('twitter', 'video'),
  soundcloud: link('soundcloud', 'audio'),
  bilibili: link('bilibili', 'video'),
  douyin: link('douyin', 'video'),
  pinterest: link('pinterest', 'video'),
  threads: link('threads', 'video'),
  reddit: link('reddit', 'video'),
  vimeo: link('vimeo', 'video'),
  aio: (c) => download(c, text(c), 'video'),
  gitclone: (c) => gitclone(c, text(c)),
  npmdl: (c) => npmdl(c, text(c)),

  // Group
  groupname: async (c) => { const g = await admin(c); if (!text(c)) throw new Error('Type the new name'); await c.sock.groupUpdateSubject(g.jid, text(c).slice(0, 100)); return ['Name changed ✅']; },
  gcdesc: async (c) => { const g = await admin(c); await c.sock.groupUpdateDescription(g.jid, text(c).slice(0, 2000)); return ['Description changed ✅']; },
  close: extra.mute,
  open: extra.unmute,
  disap1: disappearing(86400, 'Disappearing messages: 24 hours'),
  disap7: disappearing(604800, 'Disappearing messages: 7 days'),
  disap90: disappearing(7776000, 'Disappearing messages: 90 days'),
  disapoff: disappearing(0, 'Disappearing messages: off'),
  approveall: requests('approve'),
  rejectall: requests('reject'),
  poll: async (c) => {
    const [question, ...options] = text(c).split('|').map((s) => s.trim()).filter(Boolean);
    if (!question || options.length < 2 || options.length > 12) throw new Error('Example: .poll Best day? | Friday | Saturday');
    await c.sock.sendMessage(c.m.key.remoteJid, { poll: { name: question, values: options, selectableCount: 1 } });
  },
  creategc: async (c) => {
    ownerOnly(c);
    if (!text(c)) throw new Error('Type the group name');
    const g = await c.sock.groupCreate(text(c).slice(0, 100), []);
    return [`Created: ${g.subject}`, `https://chat.whatsapp.com/${await c.sock.groupInviteCode(g.id)}`];
  },

  // Owner
  restart: async (c) => {
    ownerOnly(c);
    await c.sock.sendMessage(c.m.key.remoteJid, { text: 'Restarting...' });
    setTimeout(() => process.exit(0), 1500);
  },
  stats: (c) => {
    ownerOnly(c);
    return [`Memory: ${Math.round(process.memoryUsage().rss / 1048576)} MB`, `Uptime: ${Math.floor(process.uptime() / 60)} min`, `Node: ${process.version}`, `Mode: ${c.settings.mode}`];
  },
  mode: (c) => {
    ownerOnly(c);
    const v = (c.args[0] || '').toLowerCase();
    if (!['public', 'private'].includes(v)) return [`Mode: ${c.settings.mode}`, 'Use: .mode public / .mode private'];
    c.settings.mode = v;
    return [`Mode changed to ${v} ✅`, 'Resets to the MODE setting after a restart'];
  },
  block: async (c) => { ownerOnly(c); const t = target(c); if (!t) throw new Error('Reply, mention or type a number'); await c.sock.updateBlockStatus(t, 'block'); return ['Blocked ✅']; },
  unblock: async (c) => { ownerOnly(c); const t = target(c); if (!t) throw new Error('Reply, mention or type a number'); await c.sock.updateBlockStatus(t, 'unblock'); return ['Unblocked ✅']; },
  join: async (c) => {
    ownerOnly(c);
    const code = /chat\.whatsapp\.com\/([A-Za-z0-9]{10,})/.exec(text(c))?.[1];
    if (!code) throw new Error('Example: .join https://chat.whatsapp.com/XXXX');
    await c.sock.groupAcceptInvite(code);
    return ['Joined ✅'];
  },
  leave: async (c) => {
    ownerOnly(c);
    if (!c.m.key.remoteJid.endsWith('@g.us')) throw new Error('Use this in a group');
    await c.sock.sendMessage(c.m.key.remoteJid, { text: 'Goodbye 👋' });
    await c.sock.groupLeave(c.m.key.remoteJid);
  },
  setbio: async (c) => { ownerOnly(c); if (!text(c)) throw new Error('Type the new bio'); await c.sock.updateProfileStatus(text(c).slice(0, 139)); return ['Bio updated ✅']; },

  // Tools
  password: (c) => {
    const n = Math.min(64, Math.max(8, parseInt(c.args[0], 10) || 16));
    const set = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*?';
    return [Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join('')];
  },
  base64: (c) => { if (!text(c)) throw new Error('Type some text'); return [Buffer.from(text(c)).toString('base64')]; },
  unbase64: (c) => { if (!text(c)) throw new Error('Type some base64'); return [Buffer.from(text(c), 'base64').toString('utf8')]; },
  sha256: (c) => { if (!text(c)) throw new Error('Type some text'); return [crypto.createHash('sha256').update(text(c)).digest('hex')]; },
  reverse: (c) => { if (!text(c)) throw new Error('Type some text'); return [[...text(c)].reverse().join('')]; },
  upper: (c) => { if (!text(c)) throw new Error('Type some text'); return [text(c).toUpperCase()]; },
  lower: (c) => { if (!text(c)) throw new Error('Type some text'); return [text(c).toLowerCase()]; },
  length: (c) => [`${[...text(c)].length} characters`],
  random: (c) => {
    const [a, b] = [parseInt(c.args[0], 10), parseInt(c.args[1], 10)];
    if (!Number.isInteger(a) || !Number.isInteger(b) || b < a) throw new Error('Example: .random 1 100');
    return [String(crypto.randomInt(a, b + 1))];
  },
  pick: (c) => {
    const list = text(c).split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length < 2) throw new Error('Example: .pick pizza, burger, rice');
    return [list[crypto.randomInt(list.length)]];
  },
};
