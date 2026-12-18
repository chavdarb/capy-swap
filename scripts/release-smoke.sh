#!/usr/bin/env bash
# Runs inside the disposable client container started by validate-release.sh.
set -euo pipefail

base_url=http://capy-swap:8080/v1
prompt='Reply with exactly READY.'
models=(Qwen3.8-27B Qwen4-35B-A3B Qwen3.8-Flash-Next Inkling-2-Mini Gemma-4-31B)
smoke_models=(Qwen3.8-27B Gemma-4-31B)
auth=(-H "Authorization: Bearer ${SERVER_API_KEY:?}")

apt-get update -qq
apt-get install -y --no-install-recommends jq

echo "Checking llama-swap health, authentication, and catalog."
curl -fsS --noproxy '*' --retry 5 --retry-connrefused --connect-timeout 5 --max-time 10 \
    "${base_url%/v1}/health" >/dev/null
status="$(curl -sS --noproxy '*' --max-time 10 -o /dev/null -w '%{http_code}' "$base_url/models")"
if [[ $status != 401 ]]; then
    echo "Expected HTTP 401 for a keyless catalog request, got $status." >&2
    exit 1
fi
catalog="$(curl -fsS --noproxy '*' --max-time 10 "${auth[@]}" "$base_url/models")"
diff -u <(printf '%s\n' "${models[@]}" | sort) \
    <(jq -r '.data[].id' <<< "$catalog" | sort)

for model in "${smoke_models[@]}"; do
    echo "Testing $model via the OpenAI-compatible API."
    body="$(jq -n --arg model "$model" --arg prompt "$prompt" '{
        model: $model, messages: [{role: "user", content: $prompt}],
        enable_thinking: false, chat_template_kwargs: {enable_thinking: false}, max_tokens: 32
    }')"
    result="$(curl -fsS --noproxy '*' --max-time 600 "${auth[@]}" \
        -H 'Content-Type: application/json' --data "$body" "$base_url/chat/completions")"
    if ! jq -e '(.choices[0].message.content // "") | contains("READY")' <<< "$result" >/dev/null; then
        echo "Unexpected API response from $model: $result" >&2
        exit 1
    fi
done

echo "Checking the OpenCode plugin."
test_dir="$(mktemp -d)"
tar -C /plugin --exclude=node_modules --exclude=package-lock.json -cf - . | tar -C "$test_dir" -xf -
(
    cd -- "$test_dir"
    npm install --no-package-lock --no-audit --no-fund
    npm run check
    npm test
)

npm install --global --no-audit --no-fund @opencode/cli@latest
opencode --version
cd -- "$(mktemp -d)"
# The installer signs into the plugin with this run's disposable API key.
timeout --kill-after=10s 180s /plugin/install-opencode.sh "$base_url"
unset SERVER_API_KEY

catalog="$(timeout --kill-after=10s 120s opencode --standalone models)"
diff -u <(printf 'capy-swap/%s\n' "${models[@]}" | sort) \
    <(grep '^capy-swap/' <<< "$catalog" | sort)

for model in "${smoke_models[@]}"; do
    echo "Testing $model through OpenCode."
    if ! timeout --kill-after=10s 600s opencode --standalone run --format json \
        --model "capy-swap/$model#thinking-off" -- "$prompt" > response.jsonl ||
        ! jq -se '[.[] | select(.type == "text") | .part.text] | join("") | contains("READY")' \
            response.jsonl >/dev/null; then
        echo "OpenCode did not return READY from $model." >&2
        cat response.jsonl >&2
        exit 1
    fi
done
