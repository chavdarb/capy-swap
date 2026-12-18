#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    cat <<'HELP'
Usage: install-opencode.sh [BASE_URL] [--api-key-stdin]

Register the local capy-swap plugin in OpenCode's global config.
BASE_URL is the server's OpenAI-compatible URL ending in /v1. It is the
only setting the plugin needs; this installer reads no repository config.
If BASE_URL is omitted, the installer prompts for it in a terminal.

The installer is a shell script that needs only OpenCode and jq. It edits
the JSON config opencode.json; a commented opencode.jsonc needs a manual
entry (the installer prints it).

For a protected endpoint, supply the API key with --api-key-stdin or by
exporting SERVER_API_KEY before running the installer; otherwise the
installer asks interactively whether to sign in.
HELP
    exit 0
fi

base_url=""
api_key_from_stdin=false
while (( $# )); do
    case "$1" in
        --api-key-stdin) api_key_from_stdin=true ;;
        -*)
            echo "Usage: $0 [BASE_URL] [--api-key-stdin]" >&2
            exit 1
            ;;
        *)
            if [[ -n "$base_url" ]]; then
                echo "Usage: $0 [BASE_URL] [--api-key-stdin]" >&2
                exit 1
            fi
            base_url="$1"
            ;;
    esac
    shift
done

api_key="${SERVER_API_KEY-}"
if $api_key_from_stdin; then
    if [[ -n "$api_key" ]]; then
        echo "Provide the API key with --api-key-stdin or SERVER_API_KEY, not both." >&2
        exit 1
    fi
    IFS= read -r api_key
    api_key=${api_key%$'\r'}
fi

for command in opencode jq; do
    if ! command -v "$command" >/dev/null; then
        echo "Install $command before running this script." >&2
        exit 1
    fi
done

plugin_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ -z "$base_url" ]]; then
    if [[ ! -t 0 ]]; then
        echo "Pass the llama-swap /v1 URL as an argument, for example http://127.0.0.1:8000/v1." >&2
        exit 1
    fi
    read -r -p "llama-swap base URL (e.g. http://127.0.0.1:8000/v1): " base_url
fi

base_url=${base_url%/}
if [[ $base_url != http*://* || $base_url == *@* || $base_url == *\?* || $base_url == *\#* ||
      $base_url != */v1 ]]; then
    echo "Provide an HTTP(S) URL ending in /v1, without credentials, a query, or a fragment." >&2
    exit 1
fi

config_dir="$(opencode debug paths config)"
if [[ "$config_dir" != /* || "$config_dir" == *$'\n'* ]]; then
    echo "Could not get the global config path. This installer targets OpenCode v2.5.1." >&2
    exit 1
fi

json_file="$config_dir/opencode.json"
jsonc_file="$config_dir/opencode.jsonc"
manual_instructions() {
    cat >&2 <<MANUAL
Installation failed: ${jsonc_file} is a commented config and jq cannot edit it.
Add this entry to the plugins array in ${jsonc_file}:
{
  "package": "${plugin_dir}",
  "options": {
    "baseURL": "${base_url}"
  }
}
MANUAL
    exit 1
}
if [[ -e $jsonc_file ]]; then
    manual_instructions
fi

target=$json_file
config_text=""
if [[ -e $json_file ]]; then
    # Resolve symlinks so an update preserves the config link.
    target=$(realpath -- "$json_file")
    if [[ ! -f $target ]]; then
        echo "Installation failed: ${json_file} is not a regular file." >&2
        exit 1
    fi
    config_text=$(cat -- "$target")
    if ! printf '%s\n' "$config_text" | jq -e '(type == "object") and (.plugins == null or (.plugins | type) == "array")' \
        >/dev/null 2>&1; then
        echo "Installation failed: ${json_file} is invalid JSON or has no plugins array of objects." >&2
        exit 1
    fi
fi

# Match an existing capy-swap entry: the entry string or its package field is a
# path (absolute, ./relative, ~/…, or file:) that resolves to this plugin directory.
matches=()
match_json="["
if [[ -n $config_text ]]; then
    while IFS= read -r specifier; do
        entry_match=false
        if [[ -n $specifier ]]; then
            candidate=$specifier
            if [[ $candidate == file:* ]]; then
                candidate=${candidate#file:}
                [[ $candidate == //* ]] && candidate=${candidate#//}
                candidate=${candidate//%2F//}
            elif [[ $candidate == "~/"* ]]; then
                candidate="$HOME/${candidate#\~/}"
            elif [[ $candidate == .* ]]; then
                candidate="$config_dir/$candidate"
            elif [[ $candidate != /* ]]; then
                candidate=""
            fi
            if [[ -n $candidate ]]; then
                resolved=$(realpath -m -- "$candidate" 2>/dev/null) || resolved=""
                [[ $resolved == "$plugin_dir" ]] && entry_match=true
            fi
        fi
        match_json+="${entry_match},"
        $entry_match && matches+=("$specifier")
    done < <(printf '%s\n' "$config_text" | jq -r '.plugins[]? | if type == "string" then . elif type == "object" then .package // empty else empty end')
fi
match_json="${match_json%,}]"
if (( ${#matches[@]} > 1 )); then
    echo "Installation failed: multiple capy-swap entries found in the global config. Keep one entry and rerun." >&2
    exit 1
fi

if [[ -n $config_text ]]; then
    if (( ${#matches[@]} == 1 )); then
        index=$(jq -r 'to_entries[] | select(.value) | .key' <<< "$match_json")
        updated=$(printf '%s\n' "$config_text" | jq --argjson i "$index" --arg plugin_dir "$plugin_dir" \
            --arg base_url "$base_url" '
            if (.plugins[$i] | type) == "object" then
                if .plugins[$i].options != null and (.plugins[$i].options | type) != "object" then
                    error("capy-swap options in the existing entry must be an object")
                else
                    .plugins[$i] |= (.package = $plugin_dir | (.options = ((.options // {}) | .baseURL = $base_url)))
                end
            else
                .plugins[$i] = { package: $plugin_dir, options: { baseURL: $base_url } }
            end')
    else
        updated=$(printf '%s\n' "$config_text" | jq --arg plugin_dir "$plugin_dir" --arg base_url "$base_url" '
            .plugins = ((.plugins // []) + [{ package: $plugin_dir, options: { baseURL: $base_url } }])')
    fi
else
    updated=$(jq -n --arg plugin_dir "$plugin_dir" --arg base_url "$base_url" '{
        "$schema": "https://opencode.ai/config.json",
        plugins: [{ package: $plugin_dir, options: { baseURL: $base_url } }]
    }')
fi

if [[ $updated != "$config_text" ]]; then
    target_dir=$(dirname -- "$target")
    mkdir -p -- "$target_dir"
    staging_dir=$(mktemp -d -- "$target_dir/.capy-swap-XXXXXX")
    staged="$staging_dir/config"
    printf '%s\n' "$updated" > "$staged"
    if [[ -e $target ]]; then
        chmod --reference="$target" "$staged"
        if ! cmp -s -- "$target" <(printf '%s\n' "$config_text"); then
            rm -rf -- "$staging_dir"
            echo "Installation failed: ${json_file} changed during installation. Rerun the installer." >&2
            exit 1
        fi
    else
        chmod 600 "$staged"
    fi
    mv -- "$staged" "$target"
    rm -rf -- "$staging_dir"
fi

echo "capy-swap configured in ${json_file}"

if [[ -n "$api_key" ]]; then
    # API-key entry is separate from the provider form handled by auth login --answer.
    # Load the plugin in this location before calling the low-level API.
    location="$(jq -nr --arg directory "$(pwd -P)" '$directory | @uri')"
    credentials="$(jq -Rn '{key: input}' <<< "$api_key")"
    if ! opencode models >/dev/null ||
        ! opencode api post "/api/integration/capy-swap/connect/key?location%5Bdirectory%5D=$location" \
            --data "$credentials" >/dev/null; then
        echo "Plugin configured. To retry sign-in, use /connect → capy-swap → API key." >&2
        exit 1
    fi
elif [[ -t 0 && -t 1 ]]; then
    read -r -p "Sign in now for a protected endpoint? [y/N] " answer || answer=
    if [[ "$answer" == [yY] || "$answer" == [yY][eE][sS] ]]; then
        if ! opencode auth login capy-swap --method key; then
            echo "Plugin configured. To retry sign-in, use /connect → capy-swap → API key." >&2
            exit 1
        fi
    fi
fi

echo "In OpenCode, use /connect → capy-swap → API key if sign-in is needed, then /models."
