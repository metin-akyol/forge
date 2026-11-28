"""Vercel entry point: every /api/* request is rewritten here (see vercel.json).
It reuses the same Handler as the local server; storage is Postgres via DATABASE_URL."""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from forge import Handler  # noqa: E402


class handler(Handler):
    pass
