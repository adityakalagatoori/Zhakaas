# SpareSetu Operations Runbook

Scope: the `infra/template.yaml` stack deployed by `scripts/deploy.sh`. Region: `ap-south-1`.
Stacks: `sparesetu-dev` and `sparesetu-prod` (from `infra/samconfig.toml`).

Never paste account IDs, alert addresses, request bodies, phone numbers or sheet contents into
tickets or chat. Logs record only message IDs and exception class names, so use those.

---

## 1. Deploy

**Prerequisites**

- AWS CLI and SAM CLI on PATH, with credentials for account `ap-south-1` (environment or profile).
- Python on PATH (the script checks for `sam` and `python`).
- `backend/requirements.txt` includes `mangum`.
- `ALERT_EMAIL` is set in your shell for this run. Do not write it to a file.

**Steps**

1. From the repo root, run the offline lint, build and deploy with one command:

   ```bash
   ALERT_EMAIL=<alerts-address> scripts/deploy.sh dev     # or: prod
   ```

   The script runs `sam validate --lint`, then `sam build`, then `sam deploy` with
   `Stage` and `AlertEmail` passed together. It finishes by listing the stack outputs.

2. **Prod only:** `samconfig.toml` sets `confirm_changeset = true`. Read the change set
   and type `y` only if it shows the resources you expect. Check for any `Replacement: True`
   on `SpareSetuTable`, `StockImportQueue` or `UserPool`. Those change data or identity.
3. **Confirm the alert subscription.** AWS emails a confirmation link to `AlertEmail`.
   Until it is confirmed, no alarm or budget alert is delivered. Also check the budget email.
4. Smoke test the public read route (no auth needed):

   ```bash
   curl -sS "<ApiUrl output>/api/v1/parts/match" -X POST -H "Content-Type: application/json" -d '{}'
   ```

   Any 4xx from validation is expected. A 5xx or a timeout is a failed deploy.
5. Confirm the dashboard `sparesetu-<stage>` shows data after a few minutes.

**Known deploy failure modes**

| Symptom | Cause | Fix |
|---|---|---|
| `error: set ALERT_EMAIL` | variable not set | export it for this run |
| `sam validate --lint` fails | template edit broke syntax | fix in git; do not deploy around it |
| `UPDATE_ROLLBACK_COMPLETE` | a resource update failed; CloudFormation reverted it | read the first `*_FAILED` event in the stack events |
| Stock imports all fail right after deploy | `src.ingest.import_stock` missing (`_run_import` raises `NotImplementedError`) | see section 3 |

---

## 2. Roll back

CloudFormation already rolls back a failed update on its own (`disable_rollback = false`).
Use these steps when a deploy finished but the release is bad.

1. **Stop an update in progress** (only if the change is clearly wrong):

   ```bash
   aws cloudformation cancel-update-stack --stack-name sparesetu-<stage> --region ap-south-1
   ```

2. **Roll back the code.** Find the last good commit or tag, then redeploy it:

   ```bash
   git log --oneline -n 10
   git checkout <last-good-commit>
   ALERT_EMAIL=<alerts-address> scripts/deploy.sh <stage>
   git checkout -          # return to your branch afterwards
   ```

   This is the normal rollback. The Lambda code and the template both return to the old state.
3. **Roll back a stack stuck in `UPDATE_FAILED`:**

   ```bash
   aws cloudformation rollback-stack --stack-name sparesetu-<stage> --region ap-south-1
   ```

4. **Data is not rolled back by a redeploy.** `SpareSetuTable` has `DeletionPolicy: Retain`
   and point-in-time recovery. For bad data, see section 5.
5. Watch the `Api5xxRateAlarm` and `LambdaErrorsAlarm` for 15 minutes after rollback.

**Do not delete the stack** to "reset" it. The table and the import queue hold live data.

---

## 3. Purge a stuck SQS message to the DLQ

The import queue `sparesetu-stock-import-<stage>` moves a message to its dead-letter queue
`sparesetu-stock-import-dlq-<stage>` after 5 failed receives (`maxReceiveCount: 5`). The
`stock-dlq-depth` alarm fires when that happens. This is automatic. Use the manual steps below
only when a message is stuck and will not move on its own (for example, it keeps failing while
its visibility timeout keeps renewing).

Get the queue URLs once:

```bash
SRC=$(aws sqs get-queue-url --queue-name sparesetu-stock-import-<stage> --region ap-south-1 --query QueueUrl --output text)
DLQ=$(aws sqs get-queue-url --queue-name sparesetu-stock-import-dlq-<stage> --region ap-south-1 --query QueueUrl --output text)
```

**Step A. Inspect before moving (read only):**

```bash
aws sqs get-queue-attributes --queue-url "$SRC" --region ap-south-1 \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
aws sqs get-queue-attributes --queue-url "$DLQ" --region ap-south-1 \
  --attribute-names ApproximateNumberOfMessages
```

Check the Lambda logs for the message ID. Filter on `stock import message failed` and read
`message_id` and `error_type` only. Do not print the body.

**Step B. Move one message to the DLQ by hand:**

```bash
aws sqs receive-message --queue-url "$SRC" --region ap-south-1 --max-number-of-messages 1 \
  --visibility-timeout 300 --query 'Messages[0].[MessageId,ReceiptHandle]' --output text
# note the MessageId and ReceiptHandle, then:
aws sqs send-message --queue-url "$DLQ" --region ap-south-1 --message-body "<body>"
aws sqs delete-message --queue-url "$SRC" --region ap-south-1 --receipt-handle "<ReceiptHandle>"
```

Copy the body exactly. For a body too large or awkward for the shell, save it to a local file and use
`--message-body file://<path>`. Send to the DLQ first, and delete from the source only after the send
succeeds. This order never loses a message. Note that `receive-message` does not delete, so a
message you do not move reappears after its visibility timeout.

**Step C. Move everything in the DLQ back for reprocessing** (after the bug is fixed):

```bash
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ" --region ap-south-1 \
  --attribute-names QueueArn --query Attributes.QueueArn --output text)
aws sqs start-message-move-task --source-arn "$DLQ_ARN" --region ap-south-1
```

**Step D. Purge (destructive, last resort).** `purge-queue` deletes every message with no copy.
Get the written approval of the ops lead first, and export the messages with `receive-message`
before purging if the data matters.

```bash
aws sqs purge-queue --queue-url "$DLQ" --region ap-south-1
```

Note that SQS allows one purge per queue every 60 seconds.

---

## 4. CloudWatch alarms: meaning and response

All alarms publish to the SNS topic `AlertTopic` (email subscriber `AlertEmail`).
The dashboard is `sparesetu-<stage>`.

### 4.1 `sparesetu-<stage>-api-5xx-rate`

- **Meaning:** more than 5% of API Gateway requests returned 5xx in 2 of the last 3 five-minute
  periods. It is ignored below 20 requests per period.
- **Check:** dashboard widget "API requests and errors". Then the API Lambda errors for the same
  time in the `/aws/lambda/sparesetu-api-<stage>` log group. Search for exception class names.
- **Respond:**
  1. Was there a deploy in the last 30 minutes? If yes, roll back (section 2).
  2. Is one dependency failing (DynamoDB throttling, SQS, Step Functions)? Check the matching
     service in CloudWatch metrics.
  3. Are the 5xx from one route? Check the logs by route. If it is a single route, fix that route
     and redeploy (or roll back if the cause is a recent change).
  4. Write the timeline in the incident note.

### 4.2 `sparesetu-<stage>-lambda-errors`

- **Meaning:** at least one Lambda error (API or stock import) in one five-minute period.
  This is a single-error alarm, so it can be noisy. One transient error can fire it.
- **Check:** `Errors` by function on the dashboard. Look at the import function first, since a
  message that fails all retries also appears in the DLQ alarm.
- **Respond:**
  1. Read the first error's exception class in the log group. A `NotImplementedError` from
     `_run_import` means `src.ingest.import_stock` is missing: deploy the missing module (roll back
     if needed).
  2. A `ValueError` "import body exceeds 64 KB" or "must be a JSON object" is a bad input from one
     sender. It is handled by SQS. Only the DLQ alarm matters for it.
  3. A throttling or timeout error for the API: check Duration p95 against the 15 s API timeout.
  4. If it is one transient error and it has stopped, acknowledge it in the incident note. Do not
     change code for one error.

### 4.3 `sparesetu-<stage>-stock-dlq-depth`

- **Meaning:** at least one stock import message failed all 5 receives and is in the dead-letter
  queue (`ApproximateNumberOfMessagesVisible >= 1`). Retention is 14 days.
- **Check:** the import function logs for `stock import message failed` with `message_id` and
  `error_type`. Count the failures.
- **Respond:**
  1. Identify the failure type. If it is a bug in the import code, fix and deploy, then move the
     DLQ messages back (section 3, Step C).
  2. If the data is bad, do not replay it. Record the message IDs and tell the supplier which import
     failed (no payload content in the note).
  3. Purge only after the record is saved (section 3, Step D).
  4. The alarm returns to OK when the DLQ is empty. Confirm that on the dashboard widget "Stock
     import queue depth" (dead letters series).

### 4.4 Budgets (not CloudWatch alarms, same email)

- `sparesetu-<stage>-monthly` sends email at 80% actual spend and 100% forecast spend.
- Budgets only alerts. It does not stop spending. To stop spend, remove the API event sources or
  set the throttling values on `SpareSetuApi`, then redeploy.

---

## 5. Rotate data

The stack holds no secrets. There are no API keys or passwords in the template. "Rotation" here
means the following.

**5.1 Alert address (`AlertEmail`)**

1. Redeploy with the new address: `ALERT_EMAIL=<new> scripts/deploy.sh <stage>`.
2. Confirm the new subscription email from AWS.
3. The old subscription is removed by CloudFormation when `AlertEmailSubscription` is updated.
   Check the SNS subscriptions list and the budget notification addresses.

**5.2 Cognito user credentials**

- Users change their own password through the app's "forgot password" (account recovery uses
  the verified email).
- Ops can force a reset of one user: `aws cognito-idp admin-reset-user-password --user-pool-id <UserPoolId> --username <email>`.
- Group membership (`factory`, `supplier`, `ops`) is set by ops. Remove a user's group with
  `admin-remove-user-from-group` when access must end.
- Token lifetimes are fixed in the template: access and ID tokens 1 hour, refresh token 7 days. To
  end all sessions for one user, use `admin-user-global-sign-out`.

**5.3 DynamoDB data (`SpareSetuTable`)**

- The table is retained on stack delete and has point-in-time recovery on.
- Restore a point in time to a **new** table, then compare and switch the app's `DYNAMO_TABLE`:

  ```bash
  aws dynamodb restore-table-to-point-in-time --source-table-name sparesetu-<stage> \
    --target-table-name sparesetu-<stage>-restore-<yyyymmdd> --use-latest-restorable-time --region ap-south-1
  ```

- Take an on-demand backup before any risky migration:
  `aws dynamodb create-backup --table-name sparesetu-<stage> --backup-name <name>`.
- Old backups are removed by hand with `delete-backup` once they are no longer needed.

**5.4 Front-end files (`SiteBucket`)**

- The bucket is versioned. Restore an earlier object version with `aws s3api copy-object` from the
  version ID. The bucket stays private (no public access).

---

## 6. Incident checklist: factory reports a stuck part request

Use this when a factory says a part request is stuck (no supplier response, or the hold does not
move on).

1. **Get the request ID** from the factory (`requests/<id>`). Do not ask for phone numbers or sheet
   contents. Note the time the factory saw the problem and the stage.
2. **Check the request status in the app or DynamoDB** (`PK` `requests#<id>`, read only). Note the
   current state and the last transition time.
3. **Check the hold.** If the request is in a hold window, find its Step Functions execution in
   `sparesetu-hold-<stage>` by name. The hold ends with `hold_status: expired` after `hold_seconds`.
   If the execution is `FAILED` or `TIMED_OUT`, the request will not reach `expired` and must be
   moved by hand.
4. **Check the API.** Dashboard widget "API requests and errors". If the 5xx alarm is in ALARM, this is
   a platform incident: go to section 4.1.
5. **Check the stock import.** If the part's stock was supposed to be added by an import, look for
   the import's message in the DLQ (dashboard "dead letters"). If it is there, go to section 3.
6. **Check the logs for the request ID.** Search the API log group for the request ID. Read only the
   error class names and status codes.
7. **Decide the owner.** Platform bug (5xx, Lambda errors, failed hold): fix or roll back (section 2).
   Bad data (import failed for one supplier): tell the supplier. Do not change data in place.
8. **Fix or work around.** Re-run the transition for the request through the app if the state is
   stale and the transition is valid. Otherwise record the fix needed.
9. **Tell the factory.** Give the request ID, the current status, the expected next step and the
   time it will be next checked. Do not promise a delivery date you do not control.
10. **Close the loop.** Confirm the request moved (or was resolved) and the alarms are back to OK.
    Write a short note: timeline, cause, fix, and whether any data was purged (with message IDs).
    Add a follow-up if the root cause is not fixed yet.

---

## Appendix: resource names

| Resource | Name (`<stage>` = dev or prod) |
|---|---|
| Stack | `sparesetu-<stage>` |
| DynamoDB table | `sparesetu-<stage>` |
| Import queue / DLQ | `sparesetu-stock-import-<stage>` / `sparesetu-stock-import-dlq-<stage>` |
| API function | `sparesetu-api-<stage>` |
| Import function | `sparesetu-stock-import-<stage>` |
| Hold state machine | `sparesetu-hold-<stage>` |
| SNS topic | `AlertTopic` (display name "SpareSetu alerts") |
| Dashboard | `sparesetu-<stage>` |
