import { sendInteractive } from '../../lib/sendInteractive.js';
import { detectHostingPlatform } from '../../lib/hostPlatform.js';
import { BRAND, card, rule, section, row, footer, timeGreeting } from '../../lib/brand.js';

const getPlatform = () => {
    const plat = process.platform;
    if (plat === 'win32') return 'Windows';
    if (plat === 'darwin') return 'macOS';
    if (plat === 'linux') return 'Linux';
    if (plat === 'freebsd') return 'FreeBSD';
    if (plat === 'openbsd') return 'OpenBSD';
    return plat;
};

export default {
    name: 'ping',
    aliases: ['p', 'speed', 'latency', 'response', 'pong'],
    description: 'Checks the bot response time and server status',
    run: async (context) => {
        const { client, m, prefix } = context;
        try {
            await client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } });
            await client.sendMessage(m.chat, { react: { text: '⚡', key: m.reactKey } });

            // Real round-trip latency: how long ago WhatsApp delivered this
            // command to us, i.e. the delivery leg the sender actually waits for.
            const msgTs = Number(m.messageTimestamp) || 0;
            const latency = msgTs > 0 ? Math.max(0, Date.now() - msgTs * 1000) : 0;

            const formatUptime = (seconds) => {
                const d = Math.floor(seconds / 86400);
                const h = Math.floor((seconds % 86400) / 3600);
                const min = Math.floor((seconds % 3600) / 60);
                const s = Math.floor(seconds % 60);
                return [d && `${d}d`, h && `${h}h`, min && `${min}m`, s && `${s}s`].filter(Boolean).join(' ') || '0s';
            };

            const mem = process.memoryUsage();
            const usedMB = (mem.heapUsed / 1024 / 1024).toFixed(2);
            const displayName = m.pushName || m.sender.split('@')[0].split(':')[0];
            const platform = await detectHostingPlatform(getPlatform());
            const connected = !!(client?.user?.id);

            const text = card({
                module: 'PING',
                body: [
                    `Hello, *${displayName}* — ${timeGreeting().toLowerCase()}.`,
                    '',
                    section('Performance'),
                    row('Latency', latency > 0 ? `${latency} ms` : 'instant (<1 ms)', '⚡'),
                    row('Uptime', formatUptime(process.uptime()), '⏱'),
                    '',
                    section('System'),
                    row('Memory', `${usedMB} MB`, '💾'),
                    row('Node.JS', process.version, '🟢'),
                    row('Platform', platform, '🐧'),
                    row('Connection', connected ? '✅ Connected' : '❌ Disconnected', '📡'),
                    '',
                    connected ? '💚 *Bot is running smoothly.*' : '⚠️ *Connection issue detected.*',
                    '',
                    row('Prefix', prefix || '.', '⌨️')
                ],
                tagline: BRAND.taglines.ping
            });

            await sendInteractive(client, m, text);
            await client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } });
        } catch (error) {
            await sendInteractive(client, m,
                `*❌ ${BRAND.upper} · PING*
` + rule() + '\n' +
                `*❌ FAILED*

${error.message}
` + rule() + '\n' + footer(''));
        }
    }
};
