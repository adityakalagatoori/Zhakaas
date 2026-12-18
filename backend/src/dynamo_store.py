"""DynamoDB implementation of the SpareSetu Store interface (CONTRACT.md section 5).

Single table (default name "sparesetu") with key pattern:
    PK   = "{collection}#{id}"      (partition key, string)
    SK   = "META"                   (sort key, string)
Each item also carries: collection, id, body (the document as a JSON string).

The document is stored as a JSON string, not flattened into attributes. That avoids
DynamoDB's float and Decimal restrictions and keeps round trips exact.

Query and list use a filtered Scan. Fine for the local-first scale of this app. For
production volume, add a GSI on `collection` before relying on list() or query().

Lambda or local use: select with env STORE_BACKEND=dynamo (see store.get_store()).
Tests must not call AWS. Use an injected `resource` (e.g. moto's mock_aws) or skip.

Run `python dynamo_store.py` for a self-test. It runs only if moto is installed, and
never touches real AWS.
"""

from __future__ import annotations

import json
import os
from typing import Any, Optional

if __package__:
    from .store import Store, DuplicateError, _check_collection, _check_id
else:
    from store import Store, DuplicateError, _check_collection, _check_id

SORT_KEY = "META"


def _pk(collection: str, id_: str) -> str:
    return f"{collection}#{id_}"


class DynamoStore(Store):
    """Store backed by one DynamoDB table.

    `resource` is an optional boto3 DynamoDB service resource. Inject one in tests.
    When omitted, boto3 builds one from the region and the standard AWS credential chain.
    Construction makes no network calls.
    """

    def __init__(self, table_name: str, region: Optional[str] = None, *, resource: Any = None) -> None:
        super().__init__()
        if not table_name:
            raise ValueError("table_name is required")
        if resource is None:
            import boto3  # imported lazily so the JSON backend works without boto3

            resource = boto3.resource("dynamodb", region_name=region)
        self.table_name = table_name
        self.region = region
        self._table = resource.Table(table_name)

    # ----- helpers -----
    @staticmethod
    def _key(collection: str, id_: str) -> dict:
        return {"PK": _pk(collection, id_), "SK": SORT_KEY}

    @staticmethod
    def _item(collection: str, id_: str, doc: dict) -> dict:
        return {
            **DynamoStore._key(collection, id_),
            "collection": collection,
            "id": id_,
            "body": json.dumps(doc, ensure_ascii=False, sort_keys=True, allow_nan=False),
        }

    @staticmethod
    def _decode(item: dict) -> dict:
        return json.loads(item["body"])

    # ----- backend hooks -----
    def _read(self, collection: str, id_: str) -> Optional[dict]:
        resp = self._table.get_item(Key=self._key(collection, id_), ConsistentRead=True)
        item = resp.get("Item")
        return self._decode(item) if item else None

    def _write(self, collection: str, id_: str, doc: dict) -> None:
        self._table.put_item(Item=self._item(collection, id_, doc))

    def _create_raw(self, collection: str, id_: str, doc: dict) -> bool:
        """Create-if-absent with a conditional put. False when the item already exists."""
        from botocore.exceptions import ClientError

        try:
            self._table.put_item(
                Item=self._item(collection, id_, doc),
                ConditionExpression="attribute_not_exists(PK)",
            )
            return True
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise

    def _remove(self, collection: str, id_: str) -> None:
        self._table.delete_item(Key=self._key(collection, id_))

    def _scan(self, collection: str) -> list[dict]:
        from boto3.dynamodb.conditions import Attr

        kwargs: dict[str, Any] = {
            "FilterExpression": Attr("PK").begins_with(f"{collection}#") & Attr("SK").eq(SORT_KEY),
        }
        docs: list[dict] = []
        while True:
            resp = self._table.scan(**kwargs)
            docs.extend(self._decode(item) for item in resp.get("Items", []))
            last = resp.get("LastEvaluatedKey")
            if not last:
                break
            kwargs["ExclusiveStartKey"] = last
        return docs


# ----- self-test (uses moto only; never real AWS) -----
if __name__ == "__main__":
    import sys

    try:
        from moto import mock_aws
    except ImportError:
        print("moto not installed; DynamoStore self-test skipped")
        sys.exit(0)

    import boto3

    # Dummy credentials so nothing can reach a real account even if mocking failed.
    os.environ.update({
        "AWS_ACCESS_KEY_ID": "testing",
        "AWS_SECRET_ACCESS_KEY": "testing",
        "AWS_SESSION_TOKEN": "testing",
        "AWS_DEFAULT_REGION": "ap-south-1",
    })

    def check(cond: bool, msg: str) -> None:
        if not cond:
            print(f"FAIL: {msg}")
            sys.exit(1)

    with mock_aws():
        res = boto3.resource("dynamodb", region_name="ap-south-1")
        res.create_table(
            TableName="sparesetu",
            KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"},
                       {"AttributeName": "SK", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"},
                                  {"AttributeName": "SK", "AttributeType": "S"}],
            BillingMode="PAY_PER_REQUEST",
        )
        ds = DynamoStore("sparesetu", "ap-south-1", resource=res)

        ds.put("factories", {"id": "F-001", "name": "Shree Metal", "cluster_id": "C-1", "score": 0.5})
        check(ds.get("factories", "F-001")["score"] == 0.5, "round trip")
        check(ds.get("factories", "F-999") is None, "missing -> None")
        ds.put("factories", {"id": "F-002", "name": "Sai", "cluster_id": "C-2"})
        check([d["id"] for d in ds.list("factories")] == ["F-001", "F-002"], "list sorted")
        check([d["id"] for d in ds.query("factories", cluster_id="C-2")] == ["F-002"], "query")
        check(ds.list("suppliers") == [], "collections are isolated")

        ds.create("factories", {"id": "F-003", "name": "New"})
        try:
            ds.create("factories", {"id": "F-003", "name": "Dup"})
            check(False, "create on existing id must raise")
        except DuplicateError:
            pass
        check(ds.get("factories", "F-003")["name"] == "New", "create must not overwrite")

        def failing(s: Store) -> None:
            s.put("factories", {"id": "F-001", "name": "changed"})
            s.delete("factories", "F-002")
            raise RuntimeError("boom")

        try:
            ds.transact(failing)
            check(False, "transact must re-raise")
        except RuntimeError:
            pass
        check(ds.get("factories", "F-001")["name"] == "Shree Metal", "rollback update")
        check(ds.get("factories", "F-002") is not None, "rollback delete")

        try:
            _check_collection("bogus")
            check(False, "unknown collection must raise")
        except ValueError:
            pass
        try:
            _check_id("../x")
            check(False, "bad id must raise")
        except ValueError:
            pass

    print("dynamo_store.py self-test OK (moto)")
