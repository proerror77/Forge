#!/usr/bin/env python3
"""
Create a standard Forge client workspace from templates.

Usage:
  python scripts/scaffold_client_workspace.py <client-slug> "<client-name>"
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "templates" / "client-workspace"


def copy_template(src: Path, dest: Path, client_name: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    text = src.read_text(encoding="utf-8")
    text = text.replace("[客户名称]", client_name)
    text = text.replace("[CLIENT DISPLAY NAME]", client_name)
    dest.write_text(text, encoding="utf-8")


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__.strip())
        return 2

    slug = sys.argv[1].strip()
    client_name = sys.argv[2].strip()
    if not slug or "/" in slug or ".." in slug:
        print("Invalid client slug")
        return 2

    base = ROOT / "clients" / slug
    if base.exists():
        print(f"Client workspace already exists: {base}")
        return 1

    folders = [
        "current",
        "notes",
        "proposals/generated",
        "proposals/rendered",
        "contracts/current",
        "contracts/incoming-review",
        "contracts/archive",
        "invoices/generated",
        "invoices/receipts",
        "deliverables",
    ]
    for folder in folders:
        (base / folder).mkdir(parents=True, exist_ok=True)

    copy_template(TEMPLATES / "README-template.md", base / "README.md", client_name)
    copy_template(TEMPLATES / "CLIENT-SYSTEM-CHECKLIST-template.md", base / "CLIENT-SYSTEM-CHECKLIST.md", client_name)
    copy_template(TEMPLATES / "current-README-template.md", base / "current" / "README.md", client_name)
    copy_template(TEMPLATES / "notes" / "client-brief-template.md", base / "notes" / "client-brief.md", client_name)
    copy_template(TEMPLATES / "notes" / "contacts-template.md", base / "notes" / "contacts.md", client_name)
    copy_template(TEMPLATES / "notes" / "requirements-template.md", base / "notes" / "requirements.md", client_name)
    shutil.copyfile(ROOT / "templates" / "feishu" / "backup-manifest-template.md", base / "FEISHU_BACKUP_MANIFEST.md")
    shutil.copyfile(ROOT / "templates" / "delivery" / "README-template.md", base / "deliverables" / "README.md")
    shutil.copyfile(ROOT / "templates" / "delivery" / "weekly-log-template.md", base / "deliverables" / "weekly-log.md")
    shutil.copyfile(ROOT / "templates" / "delivery" / "evidence-index-template.md", base / "deliverables" / "evidence-index.md")
    shutil.copyfile(ROOT / "templates" / "commercial" / "invoice-tracker-template.md", base / "invoices" / "README.md")

    print(f"Created {base}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
