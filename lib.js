const num = (j = '') => String(j).split('@')[0].split(':')[0];
const ids = (p) => [p.id, p.jid, p.lid, p.phoneNumber].filter(Boolean).map(num);
const senderIds = (m) => [m.key.participant, m.key.participantPn, m.key.participantAlt].filter(Boolean).map(num);

// Returns group details and who is admin
async function groupInfo(sock, m) {
  const jid = m.key.remoteJid;
  if (!jid.endsWith('@g.us')) throw new Error('Use this in a group');
  const meta = await sock.groupMetadata(jid);
  const isAdmin = (list) => meta.participants.some((p) => p.admin && ids(p).some((i) => list.includes(i)));
  return {
    jid,
    meta,
    senderAdmin: isAdmin(senderIds(m)),
    botAdmin: isAdmin([sock.user.id, sock.user.lid].filter(Boolean).map(num)),
  };
}

module.exports = { num, ids, senderIds, groupInfo };
