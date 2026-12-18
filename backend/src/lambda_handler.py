"""AWS Lambda entry points for SpareSetu.

handler                 HTTP API requests -> FastAPI app (src/api.py) via Mangum.
stock_import_handler    SQS stock-import batches -> src/ingest.py. Reports per-message failures
                        so only bad messages are retried, then moved to the dead-letter queue.

Logging never includes request bodies, phone numbers or sheet contents, only message IDs and
exception class names.
"""

from __future__ import annotations

import importlib
import json
import logging
import os
from typing import Any

from mangum import Mangum

from src.api import app

LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO").upper()
logging.getLogger().setLevel(LOG_LEVEL)
logger = logging.getLogger("sparesetu")

# Same limit as the API body cap (contract section 7).
MAX_IMPORT_BODY_BYTES = 64 * 1024

# Mangum adapts the ASGI app to API Gateway HTTP API (payload format 2.0).
# lifespan="off": the app has no startup work that must run on each cold start.
handler = Mangum(app, lifespan="off")


def _run_import(payload: dict[str, Any]) -> Any:
    """Hand one parsed import payload to the ingest module (owned by P8).

    Expected contract with P8: ingest.import_stock(payload: dict) -> report dict.
    """
    ingest = importlib.import_module("src.ingest")
    importer = getattr(ingest, "import_stock", None)
    if importer is None:
        raise NotImplementedError("src.ingest.import_stock is not available")
    return importer(payload)


def stock_import_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """SQS consumer. Returns batchItemFailures so SQS retries only the failed messages."""
    failures: list[dict[str, str]] = []
    records = event.get("Records") or []

    for record in records:
        message_id = str(record.get("messageId", "unknown"))
        try:
            body = record.get("body") or ""
            if len(body.encode("utf-8")) > MAX_IMPORT_BODY_BYTES:
                raise ValueError("import body exceeds 64 KB")
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError("import body must be a JSON object")
            _run_import(payload)
        except Exception as exc:  # noqa: BLE001 - every failure must be reported to SQS
            logger.error(
                "stock import message failed",
                extra={"message_id": message_id, "error_type": type(exc).__name__},
            )
            failures.append({"itemIdentifier": message_id})

    logger.info("stock import batch done", extra={"records": len(records), "failed": len(failures)})
    return {"batchItemFailures": failures}
