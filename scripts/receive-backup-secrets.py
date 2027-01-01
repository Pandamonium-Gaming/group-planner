#!/usr/bin/env python3
import json
import os
from pathlib import Path
import stat
import sys
import tempfile


SECRET_NAMES = {
    "GP_BACKUP_RESTIC_PASSWORD": "GP_BACKUP_RESTIC_PASSWORD",
    "GP_BACKUP_R2_ACCESS_KEY": "GP_BACKUP_R2_ACCESS_KEY",
    "GP_BACKUP_R2_SECRET_KEY": "GP_BACKUP_R2_SECRET_KEY",
    "GP_BACKUP_DISCORD_WEBHOOK_URL": "BACKUP_ALERT_URL",
}
DESTINATION = Path("/etc/group-planner/secrets")
MAX_PAYLOAD_BYTES = 16384


def install_secrets(payload: bytes, directory: Path) -> None:
    if len(payload) > MAX_PAYLOAD_BYTES:
        raise ValueError("Secret payload is too large")
    try:
        values = json.loads(payload)
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as error:
        raise ValueError("Invalid secret payload") from error
    if not isinstance(values, dict) or set(values) != set(SECRET_NAMES):
        raise ValueError("Secret payload must contain exactly the required names")
    for value in values.values():
        if (not isinstance(value, str) or not value
                or any(ord(char) < 32 or 127 <= ord(char) <= 159
                       or 0xD800 <= ord(char) <= 0xDFFF
                       or ord(char) == 0xFEFF or 0xFDD0 <= ord(char) <= 0xFDEF
                       or ord(char) & 0xFFFF in (0xFFFE, 0xFFFF)
                       for char in value)):
            raise ValueError("Secret values must be nonempty and contain no control characters")

    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) != 0o700):
        raise ValueError("Secret directory must be owned by the receiver and have mode 0700")

    lines = []
    for source, target in SECRET_NAMES.items():
        escaped = values[source].replace("\\", "\\\\").replace('"', '\\"')
        lines.append(f'{target}="{escaped}"\n')
    contents = "".join(lines).encode("utf-8")
    descriptor, temporary = tempfile.mkstemp(prefix=".backup-secrets-", dir=directory)
    try:
        with os.fdopen(descriptor, "wb") as file:
            os.fchmod(file.fileno(), 0o600)
            file.write(contents)
            file.flush()
            os.fsync(file.fileno())
        os.link(temporary, directory / "backup-secrets.env")
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main() -> int:
    if os.environ.get("SSH_ORIGINAL_COMMAND") != "receive-backup-secrets-v1":
        print("Unexpected SSH command", file=sys.stderr)
        return 1
    try:
        install_secrets(sys.stdin.buffer.read(MAX_PAYLOAD_BYTES + 1), DESTINATION)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    except OSError as error:
        print(f"Could not install backup secrets (OS error {error.errno})", file=sys.stderr)
        return 1
    print("Backup secret file installed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
