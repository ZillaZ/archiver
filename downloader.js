const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns');
const { execFile } = require('node:child_process');

const LOCKFILE  = '/tmp/archiver-downloader.lock';
const WG_DIR    = '/etc/wireguard';
const API_URL   = 'http://127.0.0.1:4334/users?platform=all';
const MULLVAD   = 'https://api.mullvad.net/www/relays/all/';
const BASE_DIR  = path.resolve(__dirname, 'downloads');
const ARCHIVE   = path.join(BASE_DIR, '.gallery-dl-archive.sqlite3');
const GALLERY   = path.resolve(__dirname, '.venv/bin/gallery-dl');
const TIMEOUT   = 5 * 60_000;

const FETCH_TIMEOUT = 15_000;

const log = (level, msg, extra = {}) =>
    console.log(JSON.stringify({ time: new Date().toISOString(), level, msg, ...extra }));

async function fetchWithTimeout(url, ms = FETCH_TIMEOUT) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
        const resp = await fetch(url, { signal: ctrl.signal });
        return resp;
    } catch (err) {
        if (err.name === 'AbortError') throw new Error(`fetch timeout after ${ms}ms: ${url}`);
        throw new Error(`fetch failed: ${err.message} (${url})`);
    } finally {
        clearTimeout(timer);
    }
}

function acquireLock() {
    try {
        const fd = fs.openSync(LOCKFILE, 'wx');
        fs.writeSync(fd, String(process.pid));
        fs.closeSync(fd);
        return true;
    } catch {
        return false;
    }
}

function releaseLock() {
    try { fs.unlinkSync(LOCKFILE); } catch { /* noop */ }
}

async function pickRelay() {
    log('info', 'Fetching Mullvad relay list');
    const resp = await fetchWithTimeout(MULLVAD);
    if (!resp.ok) throw new Error('Mullvad API returned ' + resp.status);
    const relays = await resp.json();
    const socks = relays.filter(r => r.socks_name);
    if (!socks.length) throw new Error('No SOCKS5 relays found');
    const pick = socks[Math.floor(Math.random() * socks.length)];
    log('info', 'Picked relay', { relay: pick.socks_name });
    return `socks5://${pick.socks_name}:1080`;
}

async function getUsers() {
    log('info', 'Fetching watched users from API');
    const resp = await fetchWithTimeout(API_URL);
    if (!resp.ok) throw new Error(`API returned ${resp.status}`);
    return resp.json();
}

function pickConfig() {
    const files = fs.readdirSync(WG_DIR).filter(f => f.endsWith('.conf'));
    if (!files.length) throw new Error('No WireGuard configs in ' + WG_DIR);
    return files[Math.floor(Math.random() * files.length)];
}

function ifaceName(configFile) {
    return configFile.replace(/\.conf$/, '');
}

function wgUp(configFile) {
    const name = ifaceName(configFile);
    return new Promise((resolve, reject) => {
        log('info', 'Bringing up WireGuard', { interface: name });
        execFile('sudo', ['-n', 'wg-quick', 'up', path.join(WG_DIR, configFile)], { timeout: 15_000 }, (err, stdout, stderr) => {
            if (err) {
                log('error', 'wg-quick up failed', { interface: name, stderr: stderr?.slice(-300) });
                reject(new Error(`wg-quick up failed: ${err.message}`));
            } else {
                log('info', 'WireGuard is up', { interface: name });
                resolve(name);
            }
        });
    });
}

function wgDown(name) {
    return new Promise((resolve) => {
        log('info', 'Bringing down WireGuard', { interface: name });
        execFile('sudo', ['-n', 'wg-quick', 'down', path.join(WG_DIR, name + '.conf')], { timeout: 10_000 }, (err) => {
            if (err) log('warn', 'wg-quick down failed', { interface: name, error: err.message });
            else log('info', 'WireGuard is down', { interface: name });
            resolve();
        });
    });
}

function resolveRelayHost(hostname) {
    return new Promise((resolve, reject) => {
        dns.lookup(hostname, { family: 4 }, (err, ip) => {
            if (err) reject(new Error(`DNS lookup failed for ${hostname}: ${err.message}`));
            else resolve(ip);
        });
    });
}

function routeAdd(relayIp, iface) {
    return new Promise((resolve, reject) => {
        log('info', 'Adding route for relay', { relayIp, iface });
        execFile('sudo', ['-n', 'ip', 'route', 'add', relayIp, 'dev', iface], { timeout: 5000 }, (err) => {
            if (err) {
                log('warn', 'Route add failed', { relayIp, iface, error: err.message });
                reject(err);
            } else {
                log('info', 'Route added', { relayIp, iface });
                resolve();
            }
        });
    });
}

function routeDel(relayIp, iface) {
    return new Promise((resolve) => {
        execFile('sudo', ['-n', 'ip', 'route', 'del', relayIp, 'dev', iface], { timeout: 5000 }, (err) => {
            if (err) log('warn', 'Route del failed', { relayIp, iface, error: err.message });
            resolve();
        });
    });
}

function makeThumbs(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
            makeThumbs(full);
            continue;
        }
        if (!e.name.match(/\.(mp4|webm|mov)$/i)) continue;
        const thumb = full.replace(/\.[^.]+$/, '_thumb.jpg');
        if (fs.existsSync(thumb)) continue;
        log('info', 'Generating thumb', { file: e.name });
        execFile('ffmpeg', [
            '-i', full, '-ss', '00:00:02', '-vframes', '1',
            '-s', '320x240', '-q:v', '5', '-y', thumb
        ], { timeout: 30000 }, (err) => {
            if (err) log('warn', 'Thumb gen failed', { file: e.name, error: err.message });
        });
    }
}

function runGallery(user, platform, proxyUrl) {
    return new Promise((resolve) => {
        const handle = user.username.replace(/^@/, '');
        const url = platform === 'youtube'
            ? `https://www.youtube.com/@${handle}`
            : `https://www.tiktok.com/@${handle}`;

        const outDir = path.join(BASE_DIR, platform, handle);
        fs.mkdirSync(outDir, { recursive: true });

        const args = [
            '--proxy', proxyUrl,
            '--download-archive', ARCHIVE,
            '-d', outDir,
            url
        ];

        log('info', 'Starting gallery-dl', { user: user.username, platform, args });
        const start = Date.now();

        const child = execFile(GALLERY, args, { timeout: TIMEOUT }, (err, stdout, stderr) => {
            const elapsed = Date.now() - start;
            if (err) {
                log('warn', 'gallery-dl finished with error', {
                    user: user.username, platform, elapsed,
                    code: err.code, stderr: stderr?.slice(-500)
                });
            } else {
                log('info', 'gallery-dl complete', { user: user.username, platform, elapsed });
            }
            makeThumbs(outDir);
            resolve();
        });

        child.stdout?.on('data', d => process.stdout.write(d));
        child.stderr?.on('data', d => process.stderr.write(d));
    });
}

async function main() {
    if (!acquireLock()) {
        log('warn', 'Lockfile exists — previous run still active, skipping');
        return;
    }
    log('info', 'Downloader starting');
    let wgIface, relayIp;

    try {
        const configFile = pickConfig();
        wgIface = await wgUp(configFile);

        const proxyUrl = await pickRelay();
        const relayHost = new URL(proxyUrl).hostname;
        relayIp = await resolveRelayHost(relayHost);
        await routeAdd(relayIp, wgIface);

        const users = await getUsers();
        log('info', `Found ${users.length} users`);

        for (const user of users) {
            await runGallery(user, user.platform, proxyUrl);
        }

        log('info', 'Downloader finished');
    } catch (err) {
        log('error', 'Downloader failed', { error: err.message, stack: err.stack?.split('\n').slice(0,3).join('|') });
        process.exitCode = 1;
    } finally {
        if (relayIp && wgIface) await routeDel(relayIp, wgIface);
        if (wgIface) await wgDown(wgIface);
        releaseLock();
    }
}

main();