"""Installation-local startup and recovery. Keep this module stdlib-only."""
from __future__ import annotations

import filecmp
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid
import webbrowser

ROOT = Path(__file__).resolve().parent
USERDATA = ROOT / "userdata"


def user_file(relative, *, root=ROOT, credential=False):
    """Seed once from the old installation. Publish only complete files."""
    target = root / "userdata" / Path(relative).name
    source = root / "output" / relative
    if credential:
        target = target.parent / "private" / target.name
    # v0.3.2 runs "python -I -B -c ..." in the extracted package and
    # installs every file it finds afterwards. Seeding userdata there
    # would shadow the real installation's custom rules on first launch.
    if sys.flags.isolated and sys.dont_write_bytecode and sys.argv[:1] == ["-c"]:
        return target if target.exists() else source
    if not target.exists() and source.is_file():
        import tempfile
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
            tmp = Path(f.name)
        try:
            shutil.copyfile(source, tmp)
            try:
                os.link(tmp, target)
            except FileExistsError:
                pass
        finally:
            tmp.unlink(missing_ok=True)
    return target


STATE = ROOT / ".p2f"
JOURNAL = STATE / "pending.json"
BACKUP = STATE / "backup"
INSTANCE = STATE / "instance.json"
RESULT = STATE / "update.json"
BOOT_ID = uuid.uuid4().hex
HANDOFF = os.environ.pop("P2F_UPDATE_HANDOFF", "")


def read(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Invalid state")
        return data
    except FileNotFoundError:
        return {}
    except ValueError:
        if path == JOURNAL:
            raise RuntimeError("更新恢复记录损坏，请保留 .p2f/backup 并从完整包恢复。")
        return {}


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class FileLock:
    """OS releases the lock on exit, even after a crash. Never unlink the lock."""
    def __init__(self, path):
        self.path = path
        self.file = None

    def acquire(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        f = self.path.open("a+b")
        try:
            if os.name == "nt":
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, PermissionError):
            f.close()
            return False
        self.file = f
        return True

    def close(self):
        if self.file:
            self.file.close()
            self.file = None


def probe(port):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        conn.request("GET", "/api/instance")
        resp = conn.getresponse()
        if resp.status == 200:
            return json.loads(resp.read(4096))
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return {}


def replace(source, dest):
    for attempt in range(5):
        try:
            os.replace(source, dest)
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(.15 * (attempt + 1))


def rollback():
    pending = read(JOURNAL)
    if not pending:
        return
    # Backups remain intact until the whole rollback succeeds, so it is retryable.
    for name, existed in reversed(pending["files"]):
        dst = ROOT / name
        if dst.resolve().is_relative_to((ROOT / "userdata").resolve()):
            continue
        if dst.resolve() != dst or not dst.is_relative_to(ROOT) or ".." in Path(name).parts:
            raise ValueError("恢复清单包含无效路径")
        if existed:
            if dst.is_file() and filecmp.cmp(BACKUP / name, dst, shallow=False):
                continue
            tmp = STATE / "restore.tmp"
            shutil.copy2(BACKUP / name, tmp)
            replace(tmp, dst)
        else:
            dst.unlink(missing_ok=True)
    JOURNAL.unlink()
    shutil.rmtree(BACKUP, ignore_errors=True)


def failure(job, error):
    write(RESULT, {"job": job, "running": False, "done": False,
                   "error": str(error), "status": "", "result": None})


def restart(job, port):
    env = dict(os.environ, PORT=str(port), P2F_UPDATE_HANDOFF=job)
    args = [sys.executable, "-u", str(ROOT / "web_ui.py"), "--no-browser"]
    if os.name == "nt":
        # Popen handles spaces in Windows paths. The child waits on instance.lock.
        subprocess.Popen(args, cwd=ROOT, env=env)
        raise SystemExit(0)
    os.execve(sys.executable, args, env)


def commit(state):
    write(RESULT, state)
    JOURNAL.unlink()
    shutil.rmtree(BACKUP, ignore_errors=True)


def launch():
    # Acquire before importing the database or any module being upgraded.
    lock = FileLock(STATE / "instance.lock")
    deadline = time.monotonic() + 20
    while not lock.acquire():
        other = read(INSTANCE)
        if not HANDOFF and other and probe(other["port"]).get("boot") == other["boot"]:
            url = f"http://127.0.0.1:{other['port']}"
            print(f"P2F 已在运行，复用 {url}")
            if "--no-browser" not in sys.argv and os.environ.get("NO_BROWSER") not in ("1", "true", "True"):
                webbrowser.open(url)
            return 0
        if time.monotonic() >= deadline:
            raise RuntimeError("当前目录已有 P2F 正在启动或更新，请等待完成。")
        time.sleep(.15)
    try:
        pending = read(JOURNAL)
        if pending and HANDOFF != pending["job"]:
            rollback()
            failure(pending["job"], "上次更新未完成，已恢复原版。")
            restart("", pending["port"])
        for stage in STATE.glob("stage-*"):
            if stage.is_dir() and not stage.is_symlink():
                shutil.rmtree(stage, ignore_errors=True)
        if not pending:
            shutil.rmtree(BACKUP, ignore_errors=True)
        previous = read(RESULT)
        if not pending and previous.get("running"):
            failure(previous["job"], "上次更新中断，请重新检查更新。")
        try:
            import web_ui
            return web_ui.main()
        except Exception as exc:
            if not pending or not JOURNAL.exists():
                raise
            rollback()
            failure(pending["job"], f"新版启动失败，已恢复原版。{exc}")
            restart("", pending["port"])
    finally:
        lock.close()
