"""Local cards. The caller holds the installation lock across read/modify/write."""
import hashlib
import json
import os
import sqlite3
import tempfile
import warnings
from contextlib import closing
from pathlib import Path


def read_json(path):
    if not path.exists():
        return []
    rows = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        raise ValueError("卡片库格式异常，已停止迁移")
    return rows


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    name = Path(tmp.name)
    try:
        with tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(name, path)
    finally:
        name.unlink(missing_ok=True)


def preview(row):
    """Keep localization inputs, omit PoB history, mods, tree nodes and prompts."""
    s = row.get("snapshot") or {}
    small = {k: s[k] for k in ("source", "source_label", "stats_stale", "stats_missing",
             "unavailable_fields", "import_summary", "character", "stats") if k in s}
    ps = s.get("passives_summary") or {}
    small["passives_summary"] = {k: ps[k] for k in ("total_allocated", "ascendancy_allocated") if k in ps}
    small["items"] = [{k: v for k, v in item.items() if k in (
        "slot", "db_slug", "db_name", "name", "base_type", "base_type_en", "rarity", "icon")}
        for item in s.get("items") or []]
    small["skills"] = [dict({k: v for k, v in skill.items() if k != "supports"},
                            supports=[{} for _ in skill.get("supports") or []])
                       for skill in s.get("skills") or []]
    return dict(id=row["id"], note=row.get("note"), updated_at=row.get("updated_at"), snapshot=small)


def values(row):
    if not isinstance(row.get("id"), str) or not row["id"]:
        raise ValueError("卡片缺少 ID")
    return (row["id"], row.get("updated_at") or 0, json.dumps(preview(row), ensure_ascii=False),
            json.dumps(row, ensure_ascii=False))


def migrate(conn, legacy, path):
    conn.execute("BEGIN IMMEDIATE")
    try:
        if conn.execute("PRAGMA user_version").fetchone()[0]:
            conn.rollback()
            return
        rows = []
        if legacy.exists():
            raw = legacy.read_bytes()
            backup = path.parent / "backups" / ("cards-" + hashlib.sha256(raw).hexdigest() + ".json")
            atomic_write(backup, raw)
            if backup.read_bytes() != raw:
                raise OSError("卡片备份校验失败")
            rows = read_json(backup)
        conn.execute("CREATE TABLE cards(id TEXT PRIMARY KEY, updated INTEGER, summary TEXT, body TEXT)")
        conn.execute("CREATE INDEX card_order ON cards(updated DESC)")
        conn.executemany("INSERT INTO cards VALUES(?,?,?,?)", map(values, rows))
        saved = {k: json.loads(v) for k, v in conn.execute("SELECT id,body FROM cards")}
        if len(saved) != len(rows) or any(saved.get(r["id"]) != r for r in rows):
            raise ValueError("迁移校验失败")
        conn.execute("PRAGMA user_version=1")
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def connect(path, readonly=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=15)
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            legacy = path.parent.parent / "output" / "local_builds.json"
            try:
                migrate(conn, legacy, path)
            except (ValueError, TypeError, AttributeError, sqlite3.Error, OSError) as exc:
                if not readonly or not legacy.exists():
                    raise ValueError("迁移失败，旧卡片仅可读取，请检查备份") from exc
                warnings.warn("卡片迁移失败，使用只读旧库")
                conn.close()
                return None
        if conn.execute("PRAGMA user_version").fetchone()[0] != 1:
            raise ValueError("卡片库版本不兼容，请使用新版 P2F")
        return conn
    except Exception:
        conn.close()
        raise


def load(path, card_id=None, summary=False):
    if path.suffix == ".db":
        conn = connect(path, readonly=True)
        if conn is not None:
            with closing(conn):
                sql = "SELECT summary FROM cards" if summary else "SELECT body FROM cards"
                result = (conn.execute(sql + " ORDER BY updated DESC, rowid DESC") if card_id is None
                          else conn.execute(sql + " WHERE id=?", (card_id,)))
                return [json.loads(r[0]) for r in result]
        path = path.parent.parent / "output" / "local_builds.json"
    rows = read_json(path)
    return [r for r in rows if card_id is None or r.get("id") == card_id]


def save(path, rows):
    if path.suffix != ".db":
        atomic_write(path, json.dumps(rows, ensure_ascii=False).encode())
        return
    with closing(connect(path)) as conn, conn:
        conn.executemany("INSERT OR REPLACE INTO cards VALUES(?,?,?,?)", map(values, rows))


def delete(path, card_id):
    with closing(connect(path)) as conn, conn:
        return conn.execute("DELETE FROM cards WHERE id=?", (card_id,)).rowcount > 0
