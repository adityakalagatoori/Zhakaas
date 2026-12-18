# SpareSetu: deploy readiness

Status: the template validates and builds. The stack has **not** been deployed, because AWS access for the `sarkari-deploy` user is blocked by an organization policy.

## What was verified (offline, no AWS calls)

| Check | Result |
|---|---|
| `sam validate --template infra/template.yaml --lint` (SAM CLI 1.175.0) | Valid SAM template |
| `cfn-lint infra/template.yaml` (cfn-lint 1.58.0) | No findings, exit 0 |
| `sam build` into a scratch build directory | Succeeded for `ApiFunction` and `StockImportFunction` (python3.12, x86_64) |
| Lambda handlers present in source | `src.lambda_handler.handler` (Mangum over FastAPI) and `src.lambda_handler.stock_import_handler` import and are callable from `backend/` |
| `scripts/deploy.sh` with no `ALERT_EMAIL` | Exits 2 with "set ALERT_EMAIL ... (value not printed)" |
| `scripts/deploy.sh` with an invalid `ALERT_EMAIL` | Exits 2 with "not a valid address" (value not printed) |

Notes:
- The SAM build resolves Lambda wheels for Linux, so the packaged `pydantic_core` `.so` does not load on Windows. This is expected. A runtime import check on Linux has not been run.
- `scripts/deploy.sh` was changed so it finds `sam` under Git Bash. Git Bash does not resolve the Windows launcher `sam.cmd` by bare name, so the script now tries `sam`, `sam.cmd`, then `sam.exe`. The deploy path itself has not run.
- No template changes were needed.

## The command to run once access is granted

From the repo root, in Git Bash:

```bash
ALERT_EMAIL=<your-alerts-address> AWS_PROFILE=<your-profile> bash scripts/deploy.sh dev
```

- `dev` deploys stack `sparesetu-dev`. For production, use `prod`; the prod config asks for a changeset confirmation, so run it interactively.
- Omit `AWS_PROFILE` if your credentials come from environment variables or the default profile.
- The script runs `sam validate --lint`, `sam build`, `sam deploy` and then prints stack outputs. Region is `ap-south-1`.
- After deploy, AWS sends a subscription confirmation to `ALERT_EMAIL`. Alerts do not arrive until it is confirmed.

## What the stack creates

Names use the stage suffix (`dev` or `prod`).

- **DynamoDB** table `sparesetu-<stage>`: on-demand, point-in-time recovery, SSE, retained on delete.
- **SQS** `sparesetu-stock-import-<stage>` (visibility 120 s, 5 receives before dead-lettering) and dead-letter queue `sparesetu-stock-import-dlq-<stage>` (14-day retention).
- **Step Functions** state machine `sparesetu-hold-<stage>`: a Wait state for the hold window, then marks the hold expired. Tracing on.
- **API Gateway HTTP API** (default stage, no prefix): public GET on `/api/v1/{proxy+}` and POST `/api/v1/parts/match`; Cognito JWT required for POST `/api/v1/requests`, `/api/v1/requests/{id}/transition`, `/api/v1/stock` and `/api/v1/stock/import`. Throttle 20 rps, burst 40. CORS allows only `AllowedOrigins`, which defaults to localhost.
- **Lambda** `sparesetu-api-<stage>` (512 MB, 15 s) and `sparesetu-stock-import-<stage>` (512 MB, 60 s, SQS batch of 10 with partial-failure reporting). Both use X-Ray tracing.
- **Cognito** user pool `sparesetu-<stage>` (email login, 10-character password minimum, deletion protection on), app client `sparesetu-web` (SRP and refresh-token flows, no secret), and groups `factory`, `supplier` and `ops`.
- **S3** private site bucket (all public access blocked, versioned, AES256). It is CloudFront-ready, but no CloudFront distribution is created and no site files are uploaded.
- **SNS** topic `SpareSetu alerts` with an email subscription to `ALERT_EMAIL`.
- **CloudWatch**: alarms for API 5xx rate above 5%, Lambda errors, and dead-letter queue depth; a dashboard `sparesetu-<stage>`; and log group `/aws/lambda/sparesetu-api-<stage>` (30-day retention).
- **AWS Budgets** monthly cost budget (default $5, alerts only). Emails go to `ALERT_EMAIL` at 80% actual and 100% forecast.
- IAM roles and policies that SAM generates for the functions and state machine.

## Still open before or after deploy

- **Access**: `sarkari-deploy` is blocked by an organization policy. Needs an admin to grant CloudFormation, S3 (for SAM artifacts), Lambda, API Gateway, DynamoDB, SQS, Step Functions, Cognito, SNS, CloudWatch, Budgets and IAM role creation.
- **Front-end origin**: `AllowedOrigins` is not passed by the script, so the API only accepts localhost origins. Pass the site origin as a parameter override after the front end has a URL.
- **Front end**: not deployed. The bucket is private and needs CloudFront with OAC, or another serving method.
- **Alert confirmation**: the SNS email subscription must be confirmed by clicking the AWS email.
- **Runtime check**: the handlers have not been run on Linux or against live AWS.
