"""Static checks on infra/template.yaml.

Parses the CloudFormation/SAM template with PyYAML and asserts operational and safety rules:

1. every CloudWatch alarm has at least one action that points at an SNS topic;
2. every Lambda function has a CloudWatch log group with a retention period;
3. no resource hardcodes an AWS account ID or a real email address.

The template is never modified. Run from the repo root:

    python -m pytest tests/ops -q
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml

TEMPLATE_PATH = Path(__file__).resolve().parents[2] / "infra" / "template.yaml"

# Placeholder domains that are allowed in documentation.
PLACEHOLDER_EMAIL_DOMAINS = {"example.com", "example.org", "example.net", "test.invalid"}

ACCOUNT_ID_PATTERN = re.compile(r"(?<!\d)\d{12}(?!\d)")
ARN_ACCOUNT_PATTERN = re.compile(r"arn:aws[\w-]*:[\w-]*:[\w-]*:(\d{12}):")
EMAIL_PATTERN = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")


class CfnSafeLoader(yaml.SafeLoader):
    """SafeLoader that accepts CloudFormation short-form tags such as !Ref, !Sub and !GetAtt."""


def _cfn_tag_constructor(loader: yaml.Loader, tag_suffix: str, node: yaml.Node) -> dict[str, Any]:
    tag = "!" + tag_suffix
    if isinstance(node, yaml.ScalarNode):
        value: Any = loader.construct_scalar(node)
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node, deep=True)
    else:
        value = loader.construct_mapping(node, deep=True)
    return {"__tag__": tag, "value": value}


yaml.add_multi_constructor("!", _cfn_tag_constructor, Loader=CfnSafeLoader)


def load_template() -> dict[str, Any]:
    with TEMPLATE_PATH.open(encoding="utf-8") as handle:
        data = yaml.load(handle, Loader=CfnSafeLoader)  # noqa: S506 - SafeLoader subclass
    assert isinstance(data, dict), "template root must be a mapping"
    return data


def resources_of_type(template: dict[str, Any], *types: str) -> dict[str, dict[str, Any]]:
    resources = template.get("Resources") or {}
    return {
        name: res
        for name, res in resources.items()
        if isinstance(res, dict) and res.get("Type") in types
    }


def logical_target(value: Any) -> str | None:
    """Return the logical ID a !Ref or !GetAtt points at, or None if it is not a reference."""
    if isinstance(value, dict) and "__tag__" in value:
        tag, inner = value["__tag__"], value["value"]
        if tag == "!Ref" and isinstance(inner, str):
            return inner
        if tag == "!GetAtt":
            text = inner if isinstance(inner, str) else ".".join(map(str, inner))
            return text.split(".", 1)[0]
    if isinstance(value, dict) and "Ref" in value:
        return str(value["Ref"])
    return None


def sub_text(value: Any) -> str | None:
    """Return the template text of a !Sub value (or a plain string)."""
    if isinstance(value, dict) and value.get("__tag__") == "!Sub":
        return str(value["value"])
    if isinstance(value, str):
        return value
    return None


def iter_strings(node: Any):
    """Yield every string in a nested structure, including tag values."""
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for key, val in node.items():
            if isinstance(key, str):
                yield key
            yield from iter_strings(val)
    elif isinstance(node, list):
        for item in node:
            yield from iter_strings(item)


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------

def test_template_parses_with_cfn_tags() -> None:
    template = load_template()
    assert template.get("AWSTemplateFormatVersion") == "2010-09-09"
    assert template.get("Resources"), "template must declare resources"


# ---------------------------------------------------------------------------
# 1. Every alarm has an SNS action
# ---------------------------------------------------------------------------

ALARMS = sorted(resources_of_type(load_template(), "AWS::CloudWatch::Alarm"))


def test_template_declares_alarms() -> None:
    assert ALARMS, "expected at least one CloudWatch alarm so the action checks are not vacuous"


@pytest.mark.parametrize("alarm_name", ALARMS or ["<none>"])
def test_alarm_has_sns_action(alarm_name: str) -> None:
    template = load_template()
    if alarm_name == "<none>":
        pytest.skip("no alarms in template")
    alarm = template["Resources"][alarm_name]
    actions = (alarm.get("Properties") or {}).get("AlarmActions") or []
    assert actions, f"{alarm_name} has no AlarmActions"

    topics = set(resources_of_type(template, "AWS::SNS::Topic"))
    targets = [logical_target(action) for action in actions]
    assert any(t in topics for t in targets), (
        f"{alarm_name} AlarmActions {targets} do not reference an AWS::SNS::Topic"
    )


# ---------------------------------------------------------------------------
# 2. Every Lambda has a log group with retention
# ---------------------------------------------------------------------------

def _lambda_resources(template: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return resources_of_type(template, "AWS::Lambda::Function", "AWS::Serverless::Function")


LAMBDAS = sorted(_lambda_resources(load_template()))


def test_template_declares_lambdas() -> None:
    assert LAMBDAS, "expected at least one Lambda function"


@pytest.mark.parametrize("function_name", LAMBDAS or ["<none>"])
def test_lambda_has_log_group_with_retention(function_name: str) -> None:
    template = load_template()
    if function_name == "<none>":
        pytest.skip("no Lambda functions in template")

    props = template["Resources"][function_name].get("Properties") or {}
    fn_name_text = sub_text(props.get("FunctionName"))
    assert fn_name_text, f"{function_name} must set FunctionName so its log group can be matched"

    groups = resources_of_type(template, "AWS::Logs::LogGroup")
    matching = []
    for group in groups.values():
        group_props = group.get("Properties") or {}
        group_name = sub_text(group_props.get("LogGroupName"))
        if group_name and group_name == f"/aws/lambda/{fn_name_text}":
            matching.append(group_props)

    assert matching, (
        f"{function_name} has no AWS::Logs::LogGroup named '/aws/lambda/{fn_name_text}'"
    )
    assert any("RetentionInDays" in g for g in matching), (
        f"log group for {function_name} has no RetentionInDays"
    )


# ---------------------------------------------------------------------------
# 3. No hardcoded account IDs or real emails
# ---------------------------------------------------------------------------

def test_no_hardcoded_aws_account_id() -> None:
    template = load_template()
    offenders = []
    for section in ("Resources", "Outputs", "Parameters"):
        for text in iter_strings(template.get(section) or {}):
            if ACCOUNT_ID_PATTERN.search(text) or ARN_ACCOUNT_PATTERN.search(text):
                offenders.append(text[:120])
    assert not offenders, f"12-digit account ID found in template strings: {offenders}"


def test_no_real_email_address() -> None:
    template = load_template()
    offenders = []
    for text in iter_strings(template):
        for match in EMAIL_PATTERN.finditer(text):
            domain = match.group(0).rsplit("@", 1)[1].lower()
            if domain not in PLACEHOLDER_EMAIL_DOMAINS:
                offenders.append(match.group(0))
    assert not offenders, f"email address hardcoded in template: {offenders}"
