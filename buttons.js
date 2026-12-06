// One message with picture, text and tappable buttons (like adezX).
// If WhatsApp or the library refuses it, the caller falls back to picture + text.
async function sendCard(sock, jid, { image, text, footer = 'POWERED BY ADEZ TECH', buttons, quoted, mentions = [] }) {
  const { generateWAMessageFromContent, prepareWAMessageMedia } = await import('@whiskeysockets/baileys');
  const header = image
    ? { hasMediaAttachment: true, ...(await prepareWAMessageMedia({ image }, { upload: sock.waUploadToServer })) }
    : { hasMediaAttachment: false };
  const msg = generateWAMessageFromContent(jid, {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: {
          header,
          body: { text },
          footer: { text: footer },
          contextInfo: { mentionedJid: mentions },
          nativeFlowMessage: {
            buttons: buttons.map(([label, id]) => ({ name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: label, id }) })),
          },
        },
      },
    },
  }, { userJid: sock.user.id, quoted });
  const nodes = [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }];
  if (!jid.endsWith('@g.us')) nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: nodes });
}

// Tries the button card first, then falls back to plain picture/text
async function sendWithButtons(sock, jid, opts) {
  if (process.env.BUTTONS !== 'off') {
    try { return await sendCard(sock, jid, opts); } catch (e) { console.error('Buttons failed:', e.message); }
  }
  const plain = { text: opts.text, mentions: opts.mentions };
  const content = opts.image ? { image: opts.image, caption: opts.text, mentions: opts.mentions } : plain;
  return sock.sendMessage(jid, content, opts.quoted ? { quoted: opts.quoted } : undefined);
}

// Returns the command behind a tapped button
function tapped(message) {
  try {
    const json = message?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
    if (json) return String(JSON.parse(json).id || '');
  } catch {}
  return message?.templateButtonReplyMessage?.selectedId || message?.buttonsResponseMessage?.selectedButtonId || '';
}

module.exports = { sendWithButtons, tapped };
