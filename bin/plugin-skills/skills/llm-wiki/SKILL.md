---
name: llm-wiki
description: Check the controlled office's staged Markdown against the LLM Wiki contract.
---

# Validatori LLM Wiki

Use list_validators with the assigned request, describe_validator with request and id, then run_validator with request, id and sha from office_request read. These checks cover the proposed commit, never a local draft. document is the zero-based Markdown file index. Report a failed rule to the writer. ERROR means the check did not run successfully. Recheck after each revision. Never edit the sources registry or include it in stage-changes. Review facts, citations and clarity separately.
