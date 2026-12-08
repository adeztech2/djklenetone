const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const pino = require('pino');
const { commands, trackPresence, menuButtons } = require('./commands');
const { tapped, sendWithButtons } = require('./buttons');

// Hide noisy libsignal messages (harmless "Closing session", Bad MAC, etc.)
const hide = /Closing (open )?session|Removing old closed session|Opening session|Failed to decrypt|Session error|Bad MAC/;
for (const k of ['log', 'info', 'warn', 'error']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => {
    if (typeof a[0] === 'string' && hide.test(a[0])) return;
    orig(...a);
  };
}

// Baileys can throw from background tasks after a socket closes; never let that kill the bot
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err?.message || err));
process.on('uncaughtException', (err) => console.error('Uncaught exception:', err?.message || err));

const OWNER = process.env.OWNER_NUMBER || '254111783552';
const PREFIX = process.env.PREFIX || '.';
const MODE = process.env.MODE || 'private';
const settings = { mode: MODE };
const AUTH = path.join(__dirname, 'session');

const box = (lines, title = 'DJ KLINETON.v.1') => {
  const body = lines.join('\n').split('\n').map((l) => `│ ${l}`).join('\n');
  return `╭─❏ 「 ${title.toUpperCase()} 」\n│\n${body}\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐀𝐃𝐄𝐙 𝐓𝐄𝐂𝐇`;
};

function loadSession() {
  if (fs.existsSync(path.join(AUTH, 'creds.json'))) return;
  const [head, data] = (process.env.SESSION || '').trim().split(';;;');
  if (!['KLINETON', 'ADEZ'].includes(head) || !data) throw new Error('Set SESSION to the KLINETON;;;... text from your pair site');
  const archive = JSON.parse(zlib.gunzipSync(Buffer.from(data, 'base64')).toString());
  fs.mkdirSync(AUTH, { recursive: true });
  fs.writeFileSync(path.join(AUTH, 'creds.json'), Buffer.from(archive.files['creds.json'], 'base64'));
}

let announced = false;

async function start() {
  const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    DisconnectReason,
    jidNormalizedUser
  } = await import('@whiskeysockets/baileys');
  const { state, saveCreds } = await useMultiFileAuthState(AUTH);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }), markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);
  trackPresence(sock);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection) console.log('Connection:', connection, connection === 'close' ? `code ${lastDisconnect?.error?.output?.statusCode} ${lastDisconnect?.error?.message || ''}` : '');
    if (connection === 'open') {
      console.log('DJ KLINETON.v.1 connected');
      if (!announced) {
        announced = true;
        try {
          // Give WhatsApp a moment to finish syncing before the first send
          await new Promise((r) => setTimeout(r, 5000));
          const self = jidNormalizedUser(sock.user.id);
          const connectedText = box(['Status: CONNECTED ✅', `Mode: ${MODE}`, `Prefix: ${PREFIX}`], 'Connected');
          try {
            await sendWithButtons(sock, self, {
              image: fs.readFileSync(path.join(__dirname, 'bot.jpg')),
              text: connectedText,
              buttons: [['📜 Menu', `${PREFIX}menu`], ['🏓 Ping', `${PREFIX}ping`], ['👤 Owner', `${PREFIX}owner`]],
            });
          } catch (e) {
            // Buttons are often rejected by WhatsApp; fall back to plain text
            console.error('Announce with buttons failed:', e?.message);
            await sock.sendMessage(self, { text: connectedText });
          }
        } catch (e) {
          console.error('Announce failed:', e?.message);
        }
      }
    } else if (connection === 'close') {
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
        console.error('Logged out. Pair again and update SESSION.');
      } else {
        setTimeout(() => start().catch(console.error), 3000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      // Own commands can arrive as 'append'; only accept recent ones so history is not replayed
      const recent = Date.now() / 1000 - Number(m.messageTimestamp) < 60;
      if (type !== 'notify' && !(m.key.fromMe && recent)) continue;
      // Unwrap disappearing messages
      if (m.message?.ephemeralMessage) m.message = m.message.ephemeralMessage.message;
      const text = tapped(m.message) || m.message?.conversation || m.message?.extendedTextMessage?.text || m.message?.imageMessage?.caption || m.message?.videoMessage?.caption || '';
      if (!text.startsWith(PREFIX)) continue;
      const [first, ...args] = text.slice(PREFIX.length).trim().split(/\s+/);
      const sender = [m.key.participant, m.key.participantPn, m.key.participantAlt, m.key.remoteJid, m.key.remoteJidAlt, m.key.senderPn].filter(Boolean).map((j) => j.endsWith('@g.us') ? '' : j.split('@')[0].split(':')[0]);
      const isOwner = !!m.key.fromMe || sender.includes(OWNER);
      if (settings.mode === 'private' && !isOwner) continue;
      const name = first.toLowerCase();
      if (!Object.hasOwn(commands, name)) continue;
      console.log('Command:', name);
      const react = (emoji) => sock.sendMessage(m.key.remoteJid, { react: { text: emoji, key: m.key } }).catch(console.error);
      let lines;
      let emoji = '✅';
      try {
        lines = await commands[name]({ sock, m, args, owner: OWNER, isOwner, prefix: PREFIX, mode: settings.mode, settings });
      } catch (e) {
        console.error(name, e.message);
        lines = [`❌ ${e.message}`];
        emoji = '❌';
      }
      await react(emoji);
      if (lines) await sock.sendMessage(m.key.remoteJid, { text: box(lines, name) }, { quoted: m }).catch(console.error);
    }
  });
}

const app = express();
app.get('/', (_, res) => res.send('DJ KLINETON.v.1 is running'));
app.get('/health', (_, res) => res.json({ status: 'ok', uptime: Math.floor(process.uptime()) }));
app.listen(process.env.PORT || 3000);

// Keep alive: ping our own public URL every 10 minutes
const URL_BASE = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
if (URL_BASE) {
  setInterval(() => {
    fetch(`${URL_BASE}/health`, { signal: AbortSignal.timeout(15000) })
      .then((r) => console.log('Keep alive:', r.status))
      .catch((e) => console.error('Keep alive failed:', e.message));
  }, 10 * 60 * 1000);
}

loadSession();
start().catch((e) => { console.error(e); process.exit(1); });
