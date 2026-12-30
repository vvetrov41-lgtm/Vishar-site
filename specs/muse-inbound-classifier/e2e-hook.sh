#!/usr/bin/env bash
# E2E synthetic test hook for the Muse Inbound Message Classifier (issue #1554, PR #1564).
# Polls the PUBLIC GitHub API (no credentials) for open issues in
# vvetrov41-lgtm/Vishar-site carrying the vishar-muse-task block for the
# synthetic classifier e2e task only (muse:classifier-e2e-1).
#
# Scope discipline: this hook reacts ONLY to the synthetic classifier e2e
# task. Any other task block / real agent:muse issue is ignored by design.
# Detection is by block marker in the issue body, not by label.
# Poll cadence is set at registration (900 s = 4 req/hour, inside the
# unauthenticated 60/hour budget). On any inconclusive fetch: log + silent,
# never wake.
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

REPO_OWNER="vvetrov41-lgtm"
REPO="Vishar-site"
TASK_IDS="muse:classifier-e2e-1"
API_URL="https://api.github.com/repos/${REPO_OWNER}/${REPO}/issues?state=open&per_page=100"

state="$(hook_state_get)"
seen_json="$(printf '%s' "$state" | jq -c '.seen_issue_numbers // []')"

response="$(curl --fail --silent --show-error --max-time 10 -H 'Accept: application/vnd.github+json' "$API_URL")" || {
    log "classifier-e2e github poll failed" '{"source":"api.github.com"}'
    silent "github poll inconclusive"
}

# Collect matching issue numbers per task id. Numbers are kept in
# associative arrays (bash 4+); task id per number is recorded so the
# wake payload names the task that was actually found.
declare -A matched_task=()
for tid in $TASK_IDS; do
    nums="$(printf '%s' "$response" | jq -r --arg task "$tid" '
        [ .[]
          | select(has("pull_request") | not)
          | select(.body // "" | contains("<!-- vishar-muse-task"))
          | select(.body // "" | contains($task))
          | .number
        ] | unique | .[]' 2>/dev/null)" || {
        log "classifier-e2e github response parse failed" '{}'
        silent "github response inconclusive"
    }
    for n in $nums; do
        matched_task["$n"]="$tid"
    done
done

new_numbers=()
for n in "${!matched_task[@]}"; do
    if ! printf '%s' "$seen_json" | jq -e --argjson n "$n" 'index($n) != null' >/dev/null 2>&1; then
        new_numbers+=("$n")
    fi
done

if [[ ${#new_numbers[@]} -eq 0 ]]; then
    silent "no new classifier e2e synthetic tasks"
fi

# Mark seen BEFORE waking: a crash between wake and state write must not
# cause a second wake for the same task. (Recovery if the wake itself is
# lost is the worker's Gmail-dedup check + the next manual re-run.)
all_numbers_json="$(printf '%s\n' "${!matched_task[@]}" | jq -R . | jq -s 'map(tonumber)' 2>/dev/null || printf '[]')"
merged_seen="$(printf '%s' "$state" | jq -c --argjson add "$all_numbers_json" '.seen_issue_numbers = ((.seen_issue_numbers // []) + $add | unique)')"
hook_state_set "$merged_seen"

first_new="${new_numbers[0]}"
wake_task="${matched_task[$first_new]}"
new_json="$(printf '%s\n' "${new_numbers[@]}" | sort -n | jq -R . | jq -s 'map(tonumber)')"
wake "new classifier e2e synthetic task" "{\"task_id\":\"$wake_task\",\"repo\":\"$REPO\",\"issue_numbers\":$new_json}"
