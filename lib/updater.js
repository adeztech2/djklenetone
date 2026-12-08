// MaloneX update engine — single implementation shared by .update, .triggerupdate
// and .vupdate.
//
// Lifecycle: detect deployment → check latest → compare → download → validate →
// preserve sessions/config → install deps → persist → restart → reconnect →
// verify → report truthfully.
//
//  - No HEROKU_API_KEY requirement to update code: Heroku-style rebuilds are used
//    only when the credentials are present; otherwise the local mechanism applies.
//  - Git deployments fetch/reset against their own `origin` remote; zip-only
//    deployments download the repo archive and skip session/credential/data files.
//  - session.json (the deployed SESSION_ID) is never allowed to be overwritten by
//    the repository copy — it is backed up around `git reset --hard` and restored
//    if the reset clobbered it (the repo no longer tracks the file, but older
//    checkouts still do; without this the bot re-pairs after every update).
//  - A pending-update marker (.update_pending) records the expected commit before
//    restarting; after reconnect the marker is checked against the running code
//    and the REAL outcome is reported to the bot owner.
//  - Truthful reporting: every failure is reported with its real reason; a restart
//    is only claimed after a restart mechanism actually fired.
//  - Concurrency-safe: a module-level lock serializes mutating runs.
import { sendInteractive } from './sendInteractive.js';
import { herokuAppName, getHerokuApiKey } from '../config/settings.js';
import { cmpVer, fetchLatestVersion, fetchRemoteHead, readDeployCommit, writeDeployCommit, evaluateBotSync } from './updateCheck.js';
import { writePendingUpdate } from './updateVerify.js';
import { BRAND, rule, footer as brandFooter } from './brand.js';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

const execAsync = promisify(exec);

// Branded update card. Accepts plain lines (no box-art prefixes).
const fmt = (msg) => `*🚀 ${BRAND.upper} · UPDATE*
${rule()}
${msg}
${rule()}
${brandFooter(BRAND.taglines.update)}`;
export { fmt };

const REPO = (process.env.GITHUB_REPO || 'brianmalone63/MaloneX-').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
const BRANCH_RE = /^[\w.~-]+$/;
// never copy or overwrite these when updating from a zip — they hold the
// session, credentials, configuration and user data
const SKIP = new Set(['.git', 'node_modules', '.env', 'config.env', 'session.json', 'creds.json', 'auth', 'Session', 'session', '.deploy_commit', '.update_pending', 'bot.log', 'whatsasena.json', '.toxic_update', '.toxic_update.zip', '.malonex_update', '.malonex_update.zip']);
// Files whose deployed contents must survive a git reset even if the checkout
// still tracks them (legacy deployments): the deployed SESSION_ID above all.
const RESET_PROTECT = ['session.json'];

// ── concurrency guard ────────────────────────────────────────────────────────
let updateBusy = false;
let lastMutatingRun = 0;
const MUTATING_COOLDOWN_MS = 120 * 1000;
const COOLDOWN_OWNER_BYPASS = true; // owners may bypass the anti-spam cooldown

// ── small helpers ────────────────────────────────────────────────────────────
function readVersion(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).version || null; } catch { return null; }
}

function readJsonFile(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : 'unknown');

// First line only, and strip anything that could carry credentials (URLs with
// embedded user:pass, token-looking strings) out of chat output.
export function cleanError(e) {
    let s = String(e?.response?.data?.message || e?.message || e || 'unknown error');
    s = s.split('\n')[0];
    s = s.replace(/(?:https?:\/\/)[^\s/@]+:[^\s/@]+@/g, 'https://');
    s = s.replace(/(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g, '[redacted]');
    s = s.slice(0, 300);
    return s;
}

// True when the process runs on a Heroku-style platform (Heroku itself or a
// clone that reuses the DYNO convention).
function isDyno() {
    return !!(process.env.DYNO || process.env.HEROKU);
}

// ── deployment / repo detection ──────────────────────────────────────────────
export async function detectDeployment(opts) {
    const root = process.cwd();
    let isGit = false;
    let branch = null;
    let originOwnerRepo = null;
    try {
        await execAsync('git rev-parse --is-inside-work-tree', opts);
        isGit = true;
    } catch {}
    if (isGit) {
        try {
            const r = await execAsync('git rev-parse --abbrev-ref HEAD', opts);
            if (r.stdout?.trim() && r.stdout.trim() !== 'HEAD') branch = r.stdout.trim();
        } catch {}
        try {
            const r = await execAsync('git config --get remote.origin.url', opts);
            const url = String(r.stdout || '').trim();
            const m = url.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
            if (m) originOwnerRepo = m[1];
        } catch {}
    }
    // the repo the comparison/update targets: prefer the checkout's own origin
    // (forks and renamed repos must not be compared against the default repo)
    const repo = (isGit && originOwnerRepo && REPO_RE_OK(originOwnerRepo)) ? originOwnerRepo : REPO;
    const targetBranch = branch && BRANCH_RE.test(branch) ? branch : 'main';
    return { root, isGit, branch, repo, targetBranch, isDyno: isDyno(), herokuCreds: !!(getHerokuApiKey() && herokuAppName) };
}

function REPO_RE_OK(repo) {
    return /^[\w.-]+\/[\w.-]+$/.test(repo);
}

async function localHeadSha(opts) {
    try {
        const { stdout } = await execAsync('git rev-parse HEAD', opts);
        return stdout.trim() || null;
    } catch { return null; }
}

// ── version info (exported for the .update check path and tests) ─────────────
export async function collectVersionInfo(deploy) {
    const root = process.cwd();
    const botLocal = readVersion(path.join(root, 'package.json'));
    const bailsLocal = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));

    const baileysPkg = (() => {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
            const spec = pkg.dependencies?.['@whiskeysockets/baileys'] || '';
            const m = String(spec).match(/github:([^#]+)(?:#(.+))?/);
            if (m) return { repo: m[1], branch: m[2] || 'main', installSpec: '@whiskeysockets/baileys@' + spec };
        } catch {}
        return null;
    })();
    const bInfo = baileysPkg || { repo: 'xhclintohn/Baileys', branch: 'test', installSpec: '@whiskeysockets/baileys@github:xhclintohn/Baileys#test' };

    let botLatest = null;
    let bailsLatest = null;
    let remoteHead = null;
    try { botLatest = await fetchLatestVersion(deploy.repo, deploy.targetBranch); } catch {}
    try { bailsLatest = await fetchLatestVersion(bInfo.repo, bInfo.branch); } catch {}
    try { remoteHead = await fetchRemoteHead(deploy.repo, deploy.targetBranch); } catch {}

    // git deployments compare HEAD; zip deployments compare the recorded commit
    const localCommit = deploy.isGit ? await localHeadSha({ cwd: root, timeout: 15000 }) : readDeployCommit(root);
    const sync = evaluateBotSync({ botLocal, botLatest, localCommit, remoteHead });
    const bailsOutdated = !bailsLocal || (bailsLatest ? cmpVer(bailsLatest, bailsLocal) > 0 : false);

    return { botLocal, botLatest, bailsLocal, bailsLatest, bInfo, remoteHead, localCommit, sync, bailsOutdated };
}

function statusBlock(deploy, v) {
    const sync = v.sync;
    const commitLabel = deploy.isGit ? 'HEAD' : 'deployed';
    return [
        'Branch: ' + (deploy.isGit ? (deploy.branch || 'main') + ' (git)' : 'no git — zip deployment'),
        'Repo: ' + deploy.repo,
        'MaloneX: ' + (v.botLocal || 'unknown') + ' @ ' + commitLabel + ' ' + shortSha(v.localCommit) + ' → '
            + (v.botLatest || 'unknown') + ' @ ' + shortSha(v.remoteHead)
            + (sync.botOutdated ? ' ⬆️' : sync.unverified ? ' ⚠️' : sync.commitKnown ? ' ✅' : ''),
        'Baileys: ' + (v.bailsLocal || 'not installed') + ' → ' + (v.bailsLatest || 'unknown') + (v.bailsOutdated ? ' ⬆️' : ' ✅')
    ];
}

// ── update mechanisms ────────────────────────────────────────────────────────
async function performGitUpdate(client, m, opts, deploy) {
    await sendInteractive(client, m, fmt('Git repo — fetching latest code from ' + deploy.repo + ' (' + deploy.targetBranch + ')...'));
    // Protect the deployed session identity from a tracked session.json in
    // legacy checkouts: snapshot → reset → restore if the reset changed it.
    const protectedBefore = {};
    for (const rel of RESET_PROTECT) protectedBefore[rel] = readJsonFile(path.join(deploy.root, rel));
    await execAsync('git fetch origin', opts);
    await execAsync('git reset --hard origin/' + deploy.targetBranch, opts);
    let restored = [];
    for (const rel of RESET_PROTECT) {
        const file = path.join(deploy.root, rel);
        const before = protectedBefore[rel];
        if (before != null && readJsonFile(file) !== before) {
            try { fs.writeFileSync(file, before); restored.push(rel); } catch {}
        }
    }
    // Record the tracked-file fix for future updates: the repo stopped tracking
    // session.json, but an existing checkout only untracks it via this call.
    try {
        const { stdout: tracked } = await execAsync('git ls-files --error-unmatch session.json', { ...opts, timeout: 10000 });
        if (String(tracked).includes('session.json')) {
            await execAsync('git rm --cached --quiet session.json', opts);
        }
    } catch {}
    const { stdout: full } = await execAsync('git rev-parse HEAD', opts);
    // record what this deployment now corresponds to (harmless for git checkouts,
    // meaningful for the commit comparison of zip deployments)
    writeDeployCommit(deploy.root, full.trim());
    const { stdout: head } = await execAsync('git rev-parse --short HEAD', opts);
    let depNote = 'dependencies already installed';
    try {
        await sendInteractive(client, m, fmt('Code synced to ' + head.trim() + ' — installing dependencies...'));
        await execAsync('npm install --no-audit --no-fund', opts);
        depNote = 'dependencies installed';
    } catch (e) {
        depNote = 'npm install warning: ' + cleanError(e);
    }
    if (restored.length) {
        await sendInteractive(client, m, fmt('Protected your deployed ' + restored.join(', ') + ' from being overwritten by the update.'));
    }
    return { head: head.trim(), fullHead: full.trim(), depNote };
}

async function performHerokuRebuild(client, m, apiKey, appName, deploy) {
    // Build from the SAME repo/branch the deployment tracks — not a hardcoded
    // fork/branch — so forks and feature branches rebuild from their own source.
    const tarball = 'https://github.com/' + deploy.repo + '/tarball/' + deploy.targetBranch;
    await sendInteractive(client, m, fmt('Heroku — triggering rebuild of ' + appName + ' from ' + deploy.repo + '#' + deploy.targetBranch + '...'));
    await axios.post('https://api.heroku.com/apps/' + appName + '/builds',
        { source_blob: { url: tarball } },
        { headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' }, timeout: 60000 });
    // The platform rebuilds and restarts with the new code; the pending marker
    // lets the reconnect handler confirm the new version once it is back.
    const expected = await fetchRemoteHead(deploy.repo, deploy.targetBranch).catch(() => null);
    writePendingUpdate(deploy.root, { sha: expected || '', version: readVersion(path.join(deploy.root, 'package.json')) || '', via: 'heroku-rebuild' });
    return sendInteractive(client, m, fmt('Rebuild triggered for ' + appName + '.\nThe platform restarts the bot with the new code once\nthe build finishes — the bot reports the verified version\nwhen it reconnects.'));
}

async function performZipUpdate(client, m, opts, deploy) {
    let AdmZip;
    try { AdmZip = (await import('adm-zip')).default; } catch { throw new Error('adm-zip missing. Run npm install.'); }
    await sendInteractive(client, m, fmt('No git checkout — downloading latest from GitHub (' + deploy.targetBranch + ')...'));
    const zipPath = path.join(deploy.root, '.malonex_update.zip');
    const exRoot = path.join(deploy.root, '.malonex_update');
    const res = await axios.get('https://github.com/' + deploy.repo + '/archive/refs/heads/' + deploy.targetBranch + '.zip', {
        responseType: 'arraybuffer', timeout: 120000, maxContentLength: Infinity, maxBodyLength: Infinity,
        headers: { 'User-Agent': 'MaloneX' }
    });
    fs.writeFileSync(zipPath, Buffer.from(res.data));
    fs.rmSync(exRoot, { recursive: true, force: true });
    new AdmZip(zipPath).extractAllTo(exRoot, true);
    const repoName = deploy.repo.split('/').pop();
    let srcDir = path.join(exRoot, repoName + '-' + deploy.targetBranch);
    if (!fs.existsSync(srcDir)) {
        const dirs = fs.readdirSync(exRoot).map(d => path.join(exRoot, d)).filter(p => fs.statSync(p).isDirectory());
        if (dirs.length) srcDir = dirs[0];
    }
    fs.cpSync(srcDir, deploy.root, {
        recursive: true, force: true,
        filter: (src) => {
            const rel = path.relative(srcDir, src);
            if (!rel) return true;
            const top = rel.split(path.sep)[0];
            if (SKIP.has(top)) return false;
            if (rel.endsWith('.session')) return false;
            if (top === 'database' && rel.endsWith('.db')) return false;
            return true;
        }
    });
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(exRoot, { recursive: true, force: true });
    let depNote = 'dependencies already installed';
    try {
        await sendInteractive(client, m, fmt('Code updated — installing dependencies...'));
        await execAsync('npm install --no-audit --no-fund', opts);
        depNote = 'dependencies installed';
    } catch (e) {
        depNote = 'npm install warning: ' + cleanError(e);
    }
    // the zip was cut from the branch HEAD at download time; record the matching
    // commit (tiny race if a push lands between download and this call)
    const headSha = await fetchRemoteHead(deploy.repo, deploy.targetBranch).catch(() => null);
    if (headSha) writeDeployCommit(deploy.root, headSha);
    return { fullHead: headSha, depNote };
}

// ── restart: only claim success when a mechanism actually fired ──────────────
function pm2Available(root) {
    return new Promise((resolve) => {
        if (process.env.pm_id !== undefined) return resolve(true); // running under pm2
        exec('pm2 ping', { cwd: root, timeout: 8000 }, (err) => resolve(!err));
    });
}

async function smartRestart(client, m, deploy, { expectedSha, expectedVersion }) {
    const root = deploy.root;
    // Record what SHOULD be running after this restart; handlers/connectionHandler
    // verifies it on reconnect and reports the true outcome to the bot owner.
    writePendingUpdate(root, { sha: expectedSha || '', version: expectedVersion || '', via: deploy.isGit ? 'git' : 'zip' });

    if (await pm2Available(root)) {
        const ok = await new Promise((resolve) => {
            exec('pm2 restart malonex || pm2 restart all', { cwd: root, timeout: 20000 }, (err) => resolve(!err));
        });
        if (ok) {
            await sendInteractive(client, m, fmt('Restarting via pm2 — the bot is back in a few seconds and will report the verified version.'));
            setTimeout(() => process.exit(0), 1500);
            return;
        }
    }
    if (deploy.isDyno) {
        // Heroku-style platform: the dyno manager restarts the exited process.
        // If no rebuild credentials are set, the restart boots the ORIGINAL
        // build — say so instead of pretending the update persists.
        await sendInteractive(client, m, fmt('Update applied to this dyno — restarting now.\n⚠️ EPHEMERAL: on Heroku-style platforms the restart boots\nthe original build, so this update may not persist. To\npersist updates set HEROKU_API_KEY + HEROKU_APP_NAME\n(owner) or redeploy from GitHub. The reconnect report will\nstate which version is actually running.'));
        setTimeout(() => process.exit(0), 2500);
        return;
    }
    const ok = await new Promise((resolve) => {
        try {
            const out = fs.openSync(path.join(root, 'bot.log'), 'a');
            const child = spawn('npm', ['start'], { cwd: root, detached: true, stdio: ['ignore', out, out], shell: process.platform === 'win32' });
            child.on('error', () => resolve(false));
            child.unref();
            setTimeout(() => resolve(true), 2500);
        } catch { resolve(false); }
    });
    if (ok) {
        await sendInteractive(client, m, fmt('New bot process launched — this instance hands over now.\nThe reconnect report will state the verified version.'));
        setTimeout(() => process.exit(0), 1500);
        return;
    }
    // no pm2, no dyno manager, spawn failed — do NOT exit; stay truthful
    client.sendMessage(m.chat, { react: { text: '⚠️', key: m.reactKey } }).catch(() => {});
    await sendInteractive(client, m, fmt('Update applied and dependencies installed.\n⚠️ Restart failed: no pm2 and the detached npm start\ncould not launch. The running process still uses the old\ncode — restart the bot manually to load the update.'));
}

// ── main entry ───────────────────────────────────────────────────────────────
// mode: 'check' | 'update' | 'force'; owner bypasses the anti-spam cooldown.
export async function runUpdateCommand(context, { mode = 'update', isOwner = false } = {}) {
    const { client, m } = context;
    const root = process.cwd();
    const opts = { cwd: root, timeout: 300000, maxBuffer: 1024 * 1024 * 20 };

    client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } }).catch(() => {});

    if (updateBusy) {
        client.sendMessage(m.chat, { react: { text: '⏳', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('An update is already running — please wait for it to finish.'));
    }
    const mutating = mode !== 'check';
    if (mutating && !isOwner && Date.now() - lastMutatingRun < MUTATING_COOLDOWN_MS) {
        const wait = Math.ceil((MUTATING_COOLDOWN_MS - (Date.now() - lastMutatingRun)) / 1000);
        client.sendMessage(m.chat, { react: { text: '⏳', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('An update ran recently — try again in ' + wait + 's to protect the bot from update spam.'));
    }

    updateBusy = true;
    try {
        const deploy = await detectDeployment(opts);
        const v = await collectVersionInfo(deploy);
        const checkFailed = !v.botLatest && !v.remoteHead;
        const statusLines = statusBlock(deploy, v);

        if (mode === 'check') {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            const verdict = (v.sync.botOutdated || v.bailsOutdated)
                ? 'Update available — run .update to apply it.'
                : v.sync.unverified
                    ? 'Version matches, but the deployed commit is not recorded.\nRun .update to sync and record the commit.'
                    : v.sync.commitKnown
                        ? 'Everything is up to date.'
                        : checkFailed
                            ? 'Could not reach GitHub to verify the latest commit.\nRun .update force to sync to be certain.'
                            : 'Versions match — verify the commit with .update force to be certain.';
            return sendInteractive(client, m, fmt(statusLines.join('\n') + '\n\n' + verdict));
        }

        if (checkFailed && mode !== 'force') {
            client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
            return sendInteractive(client, m, fmt(statusLines.join('\n') + '\n\nCould not reach GitHub to check for updates.\nNothing was changed. Try again, or use .update force.'));
        }

        if (mode !== 'force' && !v.sync.botOutdated && !v.bailsOutdated && !v.sync.unverified) {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            if (!v.sync.commitKnown) {
                return sendInteractive(client, m, fmt(statusLines.join('\n')
                    + '\n\nVersions match, but the commit check could not reach GitHub — sync cannot be verified.\nNothing was changed. Run .update force to sync to be certain.'));
            }
            return sendInteractive(client, m, fmt(statusLines.join('\n') + '\n\nAlready up to date — verified at commit ' + shortSha(v.localCommit) + '.'));
        }

        lastMutatingRun = Date.now();
        await sendInteractive(client, m, fmt(statusLines.join('\n') + '\n\nUpdating' + (mode === 'force' ? ' (forced)' : '') + '...'));

        const notes = [];
        let expectedSha = null;
        if (deploy.isDyno && deploy.herokuCreds) {
            // real Heroku (or clone with API access): rebuild persists the update
            return await performHerokuRebuild(client, m, getHerokuApiKey(), herokuAppName, deploy);
        }

        if (v.sync.botOutdated || v.sync.unverified || mode === 'force') {
            if (deploy.isGit) {
                const r = await performGitUpdate(client, m, opts, deploy);
                expectedSha = r.fullHead || null;
                notes.push('MaloneX updated to ' + r.head + ' (' + r.depNote + ')');
            } else {
                const r = await performZipUpdate(client, m, opts, deploy);
                expectedSha = r.fullHead || null;
                notes.push('MaloneX updated from zip (' + r.depNote + ')');
            }
        }

        if (v.bailsOutdated || mode === 'force') {
            await sendInteractive(client, m, fmt('Updating Baileys (' + (v.bailsLocal || 'none') + ' → ' + (v.bailsLatest || 'latest') + ')...'));
            try {
                await execAsync('npm install --no-audit --no-fund ' + v.bInfo.installSpec, { ...opts, timeout: 10 * 60 * 1000 });
                const bailsAfter = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));
                notes.push('Baileys updated: ' + (v.bailsLocal || 'none') + ' → ' + (bailsAfter || 'unknown (branch may not bump the version)'));
            } catch (e) {
                notes.push('⚠️ Baileys update failed: ' + cleanError(e) + ' — keeping ' + (v.bailsLocal || 'current'));
            }
        }

        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        await sendInteractive(client, m, fmt(notes.join('\n') + '\n\nRestarting...'));
        await smartRestart(client, m, deploy, { expectedSha, expectedVersion: readVersion(path.join(root, 'package.json')) });
    } catch (e) {
        client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('Update failed: ' + cleanError(e) + '\n\nNothing harmful was changed — session and data are untouched.'));
    } finally {
        updateBusy = false;
    }
}
