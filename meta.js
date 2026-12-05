/* Add or remove Meta AI from a group
 * Based on meta.js. Credits : DaraTech
 * Channel : https://whatsapp.com/channel/0029Vb8N0xYLikgHxdGh790m
 */
const { groupInfo } = require('./lib');

const META_AI_JID = '867051314767696@bot';

async function metaAI({ sock, m, isOwner }, action) {
  const g = await groupInfo(sock, m);
  if (!isOwner && !g.senderAdmin) throw new Error('Only group admins or the owner');
  if (!g.botAdmin && (action === 'remove' || g.meta.memberAddMode === false)) throw new Error('Make the bot a group admin first');
  const result = await sock.groupParticipantsUpdate(g.jid, [META_AI_JID], action);
  const status = String(result?.[0]?.status ?? '');
  if (status === '200') return [`Meta AI ${action === 'add' ? 'added' : 'removed'} ✅`, 'Channel: https://whatsapp.com/channel/0029Vb8N0xYLikgHxdGh790m'];
  if (action === 'add' && status === '409') return ['Meta AI is already here'];
  if (action === 'remove' && ['404', '406'].includes(status)) return ['Meta AI is not in this group'];
  throw new Error(`WhatsApp refused (status ${status || 'unknown'})`);
}

module.exports = metaAI;
