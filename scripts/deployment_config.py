"""Read deployment settings, falling back to the public example."""
import json
from pathlib import Path

MANIFEST = Path(__file__).resolve().parents[1] / "infra/edge-worker/deployment.json"
if not MANIFEST.exists():
    MANIFEST = MANIFEST.with_name("deployment.example.json")
DEPLOYMENT = json.loads(MANIFEST.read_text())
PROJECT = DEPLOYMENT["gcp_project"]
