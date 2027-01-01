import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const digest = body => createHash('sha256').update(body).digest('hex');
const normalize = text => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const decode = new TextDecoder('utf-8', { fatal: true });
const slug = title => (Array.from(title).slice(0, 65).join('')
  .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/[. ]+$/g, '') || '无标题');

// SQLite commits both the edit and a durable file-write request. Never write a file
// while a nested transaction (e.g. restore or a sync batch) can still roll back.
export class MarkdownFolder {
  constructor(repo) {
    this.repo = repo;
    this.db = repo.db;
    this.dir = path.join(repo.dataDir, 'Markdown');
    this.errors = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS md_files (
        note_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        digest TEXT NOT NULL, title TEXT NOT NULL, managed INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS md_pending (id TEXT PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS md_insert AFTER INSERT ON notes BEGIN
        INSERT OR IGNORE INTO md_pending VALUES(NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS md_edit AFTER UPDATE OF body,title,locked,remote_type ON notes
        WHEN NEW.body IS NOT OLD.body OR NEW.title IS NOT OLD.title
          OR NEW.locked IS NOT OLD.locked OR NEW.remote_type IS NOT OLD.remote_type BEGIN
        INSERT OR IGNORE INTO md_pending VALUES(NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS md_delete AFTER DELETE ON notes BEGIN
        INSERT OR IGNORE INTO md_pending VALUES(OLD.id);
      END;
      CREATE TRIGGER IF NOT EXISTS md_lock AFTER INSERT ON settings WHEN NEW.key='app_lock' BEGIN
        INSERT OR IGNORE INTO md_pending SELECT id FROM notes;
      END;
      CREATE TRIGGER IF NOT EXISTS md_relock AFTER UPDATE ON settings WHEN NEW.key='app_lock' BEGIN
        INSERT OR IGNORE INTO md_pending SELECT id FROM notes;
      END;
      INSERT OR IGNORE INTO md_pending SELECT id FROM notes;
      INSERT OR IGNORE INTO md_pending SELECT note_id FROM md_files;
    `);
    this.db.afterCommit = () => this.flush();
    this.scan();
    // Debouncing avoids treating an editor's truncate + rewrite as two edits.
    this.timer = setInterval(() => this.scan(false), 1500);
    this.timer.unref();
  }

  get status() {
    return { pending: this.errors.size, error: this.errors.values().next().value || '',
      paused: !!this.repo.getLockConfig()?.enabled };
  }

  close() {
    clearInterval(this.timer);
    this.db.afterCommit = null;
    this.flush();
  }

  attempt(key, fn) {
    try {
      fn();
      this.errors.delete(key);
    } catch (e) {
      this.errors.set(key, `Markdown 文件未能读写（${e.code || e.message}），本地数据库保留了笔记。请检查 data/Markdown。`);
    }
  }

  ready() {
    fs.mkdirSync(this.dir, { recursive: true });
    if (fs.lstatSync(this.dir).isSymbolicLink()) throw new Error('不支持链接目录');
  }

  read(name) {
    if (name !== path.basename(name) || !/\.md$/i.test(name) || name.includes(':')) throw new Error('非法文件名');
    const file = path.join(this.dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw new Error('不支持的文件');
    return normalize(decode.decode(fs.readFileSync(file)));
  }

  scan(force = true) {
    if (this.busy) return;
    this.busy = true;
    const before = this.status.error;
    this.attempt('folder', () => {
      this.ready();
      if (this.status.paused) return;
      const entries = fs.readdirSync(this.dir, { withFileTypes: true });
      const now = Date.now();
      for (const entry of entries) {
        const name = entry.name;
        if (!entry.isFile() || !/^[^.~].*\.md$/i.test(name)) continue;
        this.attempt('file:' + name, () => {
          const stat = fs.statSync(path.join(this.dir, name));
          if (!force && now - stat.mtimeMs < 750) return;
          const meta = this.db.get('SELECT * FROM md_files WHERE name=?', name);
          if (meta) {
            if (force || stat.ctimeMs >= (this.lastScan || 0) - 2500 || stat.mtimeMs >= (this.lastScan || 0) - 2500)
              this.db.run('INSERT OR IGNORE INTO md_pending VALUES(?)', meta.note_id);
            return;
          }
          const body = this.read(name);
          if (body === null) return;
          this.db.transaction(() => {
            const title = name.slice(0, -3);
            const note = this.repo.createNote({ title, body });
            this.db.run('INSERT INTO md_files VALUES(?,?,?,?,0)', note.id, name, digest(body), title);
          });
          this.repo.emitChange('external-file');
        });
      }
      this.lastScan = now;
      // A missing file never implies deleting a note or a blog post.
      if (force || now - (this.checked || 0) > 15000) {
        const files = new Set(entries.map(e => e.name.toLowerCase()));
        for (const m of this.db.all('SELECT note_id,name FROM md_files')) {
          if (!files.has(m.name.toLowerCase())) this.db.run('INSERT OR IGNORE INTO md_pending VALUES(?)', m.note_id);
        }
        this.checked = now;
      }
      for (const key of this.errors.keys()) {
        if (key.startsWith('file:') && !entries.some(e => e.name === key.slice(5))) this.errors.delete(key);
      }
    });
    this.busy = false;
    this.flush();
    if (before !== this.status.error) this.repo.emitChange('markdown');
  }

  flush() {
    if (this.busy) return;
    this.busy = true;
    const before = this.status.error;
    try {
      const rows = this.db.all('SELECT id FROM md_pending');
      if (!rows.length) return;
      this.attempt('folder', () => {
        this.ready();
        const paused = this.status.paused;
        for (const { id } of rows) this.attempt(id, () => this.reconcile(id, paused));
      });
    } finally {
      this.busy = false;
      if (before !== this.status.error) this.repo.emitChange('markdown');
    }
  }

  reconcile(id, paused) {
    const m = this.db.get('SELECT * FROM md_files WHERE note_id=?', id);
    const row = this.db.get('SELECT id,title,body,remote_type,locked,local_rev FROM notes WHERE id=?', id);
    const external = m && this.read(m.name);
    const changed = external != null && digest(external) !== m.digest;
    const oldPath = m && path.join(this.dir, m.name);
    if (!row || paused || row.locked) {
      // Never delete a file edited or originally supplied by the user on lock.
      if (external != null && !row && (!m.managed || changed)) {
        const archive = path.join(this.dir, '已移除');
        fs.mkdirSync(archive, { recursive: true });
        fs.renameSync(oldPath, path.join(archive, randomUUID() + '.md'));
      } else if (external != null && !changed && m.managed) fs.unlinkSync(oldPath);
      else if (external != null && (changed || row)) throw new Error('请将外部文件移出目录');
      this.db.run('DELETE FROM md_files WHERE note_id=?', id);
      this.db.run('DELETE FROM md_pending WHERE id=?', id);
      return;
    }
    let body = normalize(row.body);
    if (changed && body !== external) {
      if (!row.remote_type && digest(body) === m.digest) {
        this.repo.updateNote(id, { body: external, expectedLocalRev: row.local_rev, holdForReview: true });
        body = external;
      } else {
        // Never publish an edit made outside the app or overwrite either side.
        this.db.transaction(() => {
          const copy = this.repo.createNote({ title: row.title + '（外部修改）', body: external });
          this.db.run('DELETE FROM md_files WHERE note_id=?', id);
          this.db.run('INSERT INTO md_files VALUES(?,?,?,?,0)', copy.id, m.name, digest(external), copy.title);
        });
        this.repo.emitChange('external-copy');
        return this.reconcile(id, paused);
      }
    }

    const hash = digest(body);
    const rename = m && m.managed && m.title !== row.title;
    let name = m?.name;
    if (!name || rename) {
      const base = slug(row.title) + ' - ' + digest(id).slice(0, 10);
      name = base + '.md';
      if (m && name.toLowerCase() === m.name.toLowerCase()) name = m.name;
      else if (fs.existsSync(path.join(this.dir, name))) name = base + '-' + randomUUID().slice(0, 8) + '.md';
    }
    if (external !== body || name !== m?.name) {
      const target = path.join(this.dir, name);
      const tmp = path.join(this.dir, '.' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(tmp, body, { flag: 'wx', flush: true });
        if (this.read(name) !== (name === m?.name ? external : null)) throw new Error('文件已被修改');
        fs.renameSync(tmp, target);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      if (rename && name !== m.name && external != null && this.read(m.name) === external) fs.unlinkSync(oldPath);
    }
    this.db.run('INSERT INTO md_files VALUES(?,?,?,?,?) ON CONFLICT(note_id) DO UPDATE SET name=excluded.name,digest=excluded.digest,title=excluded.title', id, name, hash, row.title, m?.managed ?? 1);
    this.db.run('DELETE FROM md_pending WHERE id=?', id);
  }
}
