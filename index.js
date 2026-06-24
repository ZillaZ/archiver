const express = require('express')
const cors = require('cors')
const path = require('node:path')
const fs = require('node:fs')
const sqlite = require('node:sqlite')

const database = new sqlite.DatabaseSync(path.resolve(__dirname, 'data', 'database.db'))

database.exec(`
CREATE TABLE IF NOT EXISTS WatchedUsers (
    username TEXT NOT NULL,
    platform TEXT NOT NULL,
    watchVideos INTEGER NOT NULL,
    watchLives INTEGER NOT NULL
)
`)

const statements = {
    watchUser: database.prepare("INSERT INTO WatchedUsers VALUES (?, ?, ?, ?)"),
    unwatchUser: database.prepare("DELETE FROM WatchedUsers WHERE username = ? AND platform = ?"),
    listUsers: database.prepare("SELECT * FROM WatchedUsers"),
    listYoutubeUsers: database.prepare("SELECT * FROM WatchedUsers WHERE platform = 'youtube'"),
    listTikTokUsers: database.prepare("SELECT * FROM WatchedUsers WHERE platform = 'tiktok'")
}

// --- helpers ---
function getAllUsers() {
    return statements.listUsers.all()
}

function getYoutubeUsers() {
    return statements.listYoutubeUsers.all()
}

function getTiktokUsers() {
    return statements.listTikTokUsers.all()
}

const app = express()

const downloadsDir = path.resolve(__dirname, 'downloads')

app.use(cors())
app.use(express.json())

app.get('/api/file', (req, res) => {
    const filePath = req.query.path || ''
    const resolved = path.resolve(downloadsDir, filePath)

    if (!resolved.startsWith(downloadsDir)) {
        return res.status(403).json({ error: 'Path traversal denied' })
    }

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return res.status(404).json({ error: 'File not found' })
    }

    const ext = path.extname(resolved).toLowerCase()
    const mime = {
        '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
        '.gif': 'image/gif', '.webp': 'image/webp',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac'
    }[ext] || 'application/octet-stream'

    res.setHeader('Content-Type', mime)
    res.setHeader('Accept-Ranges', 'bytes')
    res.sendFile(resolved)
})

app.get('/api/thumb', (req, res) => {
    const filePath = req.query.path || ''
    const resolved = path.resolve(downloadsDir, filePath)

    if (!resolved.startsWith(downloadsDir)) {
        return res.status(403).json({ error: 'Path traversal denied' })
    }

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return res.status(404).json({ error: 'File not found' })
    }

    const ext = path.extname(resolved).toLowerCase()

    if (['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext)) {
        return res.sendFile(resolved)
    }

    if (!['.mp4', '.webm', '.mov'].includes(ext)) {
        return res.status(400).json({ error: 'Unsupported file type' })
    }

    const thumbPath = resolved.replace(/(\.[^.]+)$/, '_thumb.jpg')

    if (fs.existsSync(thumbPath)) {
        return res.sendFile(thumbPath)
    }

    res.status(404).json({ error: 'No thumbnail available' })
})

app.use('/', express.static(path.resolve(__dirname, 'public')))

app.get('/users', (req, res) => {
    const platform = req.query.platform

    if (!platform) {
        return res.status(400).send('Missing platform')
    }

    let users

    if (platform === 'youtube') {
        users = getYoutubeUsers()
    } else if (platform === 'tiktok') {
        users = getTiktokUsers()
    } else if (platform === 'all') {
        users = getAllUsers()
    } else {
        return res.status(400).send('Invalid platform')
    }

    res.json(users)
})

app.post('/users', (req, res) => {
    const { username, platform, watchVideos, watchLives } = req.body

    if (!username || !platform) {
        return res.status(400).send('Missing fields')
    }

    try {
        statements.watchUser.run(
            username,
            platform,
            watchVideos ? 1 : 0,
            watchLives ? 1 : 0
        )

        res.status(201).send('User added')
    } catch (err) {
        console.error(err)
        res.status(500).send('Database error')
    }
})

app.delete('/users', (req, res) => {
    const { username, platform } = req.body

    if (!username || !platform) {
        return res.status(400).send('Missing fields')
    }

    try {
        statements.unwatchUser.run(username, platform)
        res.send('User removed')
    } catch (err) {
        console.error(err)
        res.status(500).send('Database error')
    }
})

app.get('/api/dir', (req, res) => {
    const reqPath = req.query.path || ''
    const resolved = path.resolve(downloadsDir, reqPath)

    if (!resolved.startsWith(downloadsDir)) {
        return res.status(403).json({ error: 'Path traversal denied' })
    }

    if (!fs.statSync(resolved).isDirectory()) {
        return res.status(400).json({ error: 'Not a directory' })
    }

    const entries = fs.readdirSync(resolved, { withFileTypes: true })
        .filter(e => !e.name.startsWith('.'))
        .filter(e => {
            if (!e.isDirectory()) return true
            const sub = fs.readdirSync(path.join(resolved, e.name))
            return sub.some(s => !s.startsWith('.'))
        })
        .map(e => ({
            name: e.name,
            type: e.isDirectory() ? 'directory' : 'file',
            size: e.isFile() ? fs.statSync(path.join(resolved, e.name)).size : null,
            ext: e.isFile() ? path.extname(e.name).slice(1).toLowerCase() : null
        }))
        .sort((a, b) => {
            if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
            return a.name.localeCompare(b.name)
        })

    const parts = path.relative(downloadsDir, resolved).split(path.sep).filter(Boolean)
    const breadcrumb = parts.length ? [{ name: 'Home', path: '' }, ...parts.map((p, i) => ({
        name: p,
        path: parts.slice(0, i + 1).join('/')
    }))] : [{ name: 'Home', path: '' }]

    res.json({ path: reqPath, breadcrumb, entries })
})

app.listen(4334, () => {
    console.log('Listening on port 4334')
})
