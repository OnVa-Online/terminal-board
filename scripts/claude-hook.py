#!/usr/bin/env python3
"""Install or remove Terminal Board's Notification hook in ~/.claude/settings.json.

    python3 scripts/claude-hook.py install     # backs up settings.json, adds the hook, prints the diff
    python3 scripts/claude-hook.py uninstall   # removes only that hook

Run it yourself (the user): agents must not modify ~/.claude/ on their own.
The hook is an HTTP hook on Notification (permission_prompt, elicitation_dialog,
elicitation_url_dialog, agent_needs_input). It has no decision control: it can
never approve or deny anything. When the board is not running, the POST fails
silently (non-blocking). Other hooks are left untouched.
"""
import difflib
import json
import os
import shutil
import sys
import time

SETTINGS = os.environ.get("TB_CLAUDE_SETTINGS") or os.path.expanduser("~/.claude/settings.json")
BACKUP_DIR = os.environ.get("TB_DATA_DIR") or os.path.expanduser("~/.terminal-board")
URL = "http://127.0.0.1:4317/api/hooks/claude"
ENTRY = {
    "matcher": "permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input",
    "hooks": [{"type": "http", "url": URL, "timeout": 3}],
}


def is_ours(group):
    return any(h.get("type") == "http" and h.get("url") == URL for h in group.get("hooks", []))


def main(action):
    raw = open(SETTINGS, encoding="utf-8").read()
    settings = json.loads(raw)
    lines = raw.splitlines()
    indent = len(lines[1]) - len(lines[1].lstrip(" ")) if len(lines) > 1 else 2
    hooks = settings.setdefault("hooks", {})
    groups = [g for g in hooks.get("Notification", []) if not is_ours(g)]
    if action == "install":
        groups.append(ENTRY)
    if groups:
        hooks["Notification"] = groups
    else:
        hooks.pop("Notification", None)
    out = json.dumps(settings, indent=indent, ensure_ascii=False) + ("\n" if raw.endswith("\n") else "")
    if out == raw:
        print("Nothing to change.")
        return
    os.makedirs(BACKUP_DIR, exist_ok=True)
    backup = os.path.join(BACKUP_DIR, "settings.json.bak-" + time.strftime("%y%m%d-%H%M%S"))
    shutil.copy2(SETTINGS, backup)
    tmp = SETTINGS + ".tb-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(out)
    os.replace(tmp, SETTINGS)
    sys.stdout.writelines(difflib.unified_diff(raw.splitlines(True), out.splitlines(True), "settings.json (before)", "settings.json (after)"))
    print(f"\nBackup: {backup}")
    print("New Claude Code sessions pick the hook up; running ones may need /hooks to review it.")


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("install", "uninstall"):
        sys.exit(__doc__)
    main(sys.argv[1])
