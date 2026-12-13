#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    cat <<'HELP'
Usage: install-opencode.sh [BASE_URL]

Register the local llama-swap plugin in OpenCode's global config.
BASE_URL is the server's OpenAI-compatible URL ending in /v1.
If omitted, use SERVER_BASE_URL from the environment or repository .env,
appending /v1. If unset, prompt in a terminal.
HELP
    exit 0
fi

if (( $# > 1 )) || [[ ${1:-} == -* ]]; then
    echo "Usage: $0 [BASE_URL]" >&2
    exit 1
fi

for command in opencode node npm; do
    if ! command -v "$command" >/dev/null; then
        echo "Install $command before running this script." >&2
        exit 1
    fi
done

base_url="${1:-}"
plugin_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ -z "$base_url" ]]; then
    root_dir="$(cd -- "$plugin_dir/../.." && pwd)"
    source "$root_dir/scripts/dotenv.sh"
    server_url=${SERVER_BASE_URL-$(dotenv_value "$root_dir/.env" SERVER_BASE_URL)}
    while [[ $server_url == */ ]]; do
        server_url=${server_url%/}
    done
    if [[ -n "$server_url" ]]; then
        base_url="$server_url/v1"
    fi
fi
if [[ -z "$base_url" ]]; then
    if [[ ! -t 0 ]]; then
        echo "Set SERVER_BASE_URL or pass the llama-swap /v1 URL as an argument." >&2
        exit 1
    fi
    read -r -p "llama-swap base URL (e.g. http://127.0.0.1:8000/v1): " base_url
fi

config_dir="$(opencode debug paths config)"
if [[ "$config_dir" != /* || "$config_dir" == *$'\n'* ]]; then
    echo "Could not get the global config path. This installer targets OpenCode v2.5.1." >&2
    exit 1
fi

temp_dir="$(mktemp -d)"
trap 'rm -rf -- "$temp_dir"' EXIT
npm install --prefix "$temp_dir" --global=false --no-audit --no-fund --no-package-lock --ignore-scripts \
    --loglevel=error jsonc-parser@3.3.1 >/dev/null

node - "$config_dir" "$plugin_dir" "$base_url" "$temp_dir/node_modules/jsonc-parser" <<'NODE'
const fs = require("node:fs");
const { homedir } = require("node:os");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const [configDir, pluginDir, rawURL, parserPath] = process.argv.slice(2);
const { applyEdits, modify, parse, printParseErrorCode } = require(parserPath);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function isLocalPlugin(entry, filename) {
    let specifier = typeof entry === "string" ? entry : entry?.package;
    if (typeof specifier !== "string") return false;
    if (specifier.startsWith("file:")) specifier = fileURLToPath(specifier);
    if (specifier.startsWith("~/")) specifier = path.join(homedir(), specifier.slice(2));
    if (!path.isAbsolute(specifier) && !specifier.startsWith(".")) return false;
    const resolved = path.resolve(path.dirname(filename), specifier);
    if (resolved === pluginDir) return true;
    return fs.existsSync(resolved) && fs.realpathSync(resolved) === pluginDir;
}

function readConfig(filename) {
    // Resolve symlinks so an update preserves the config link.
    const target = fs.realpathSync(filename);
    const stat = fs.statSync(target);
    if (!stat.isFile()) throw new Error(`${filename} is not a regular file.`);
    const text = fs.readFileSync(target, "utf8");
    const errors = [];
    const jsonc = filename.endsWith(".jsonc");
    const config = parse(text, errors, { allowTrailingComma: jsonc, disallowComments: !jsonc });
    if (errors.length) {
        const { error, offset } = errors[0];
        throw new Error(`${filename} at offset ${offset}: ${printParseErrorCode(error)}.`);
    }
    if (!isObject(config) || (config.plugins !== undefined && !Array.isArray(config.plugins))) {
        throw new Error(`${filename} must contain a config object with an optional plugins array.`);
    }
    return { filename, target, text, config, mode: stat.mode & 0o777 };
}

try {
    const url = new URL(rawURL);
    const baseURL = url.href.replace(/\/+$/, "");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || !baseURL.endsWith("/v1")) {
        throw new Error("Provide an HTTP(S) URL ending in /v1, without credentials, a query, or a fragment.");
    }

    const jsonFile = path.join(configDir, "opencode.json");
    const jsoncFile = path.join(configDir, "opencode.jsonc");
    const files = [jsonFile, jsoncFile].filter((filename) => fs.lstatSync(filename, { throwIfNoEntry: false }))
        .map(readConfig);
    const matches = files.flatMap((file) => (file.config.plugins ?? []).flatMap((entry, index) =>
        isLocalPlugin(entry, file.filename) ? [{ file, entry, index }] : []));
    if (matches.length > 1) {
        throw new Error("Multiple llama-swap entries found in the global config. Keep one entry and rerun.");
    }

    const match = matches[0];
    const file = match?.file ?? files.at(-1) ?? {
        filename: jsonFile,
        target: jsonFile,
        text: '{\n  "$schema": "https://opencode.ai/config.json"\n}\n',
        config: {},
        mode: 0o600,
    };
    const plugin = { package: pluginDir, options: { baseURL } };
    const formattingOptions = { insertSpaces: true, tabSize: 2, eol: file.text.includes("\r\n") ? "\r\n" : "\n" };
    let updated = file.text;
    const edit = (key, value) => {
        updated = applyEdits(updated, modify(updated, key, value, { formattingOptions }));
    };

    if (isObject(match?.entry)) {
        const { entry, index } = match;
        if (entry.options !== undefined && !isObject(entry.options)) {
            throw new Error(`llama-swap options in ${file.filename} must be an object.`);
        }
        if (entry.package !== pluginDir) edit(["plugins", index, "package"], pluginDir);
        if (entry.options?.baseURL !== baseURL) edit(["plugins", index, "options", "baseURL"], baseURL);
    } else if (file.config.plugins) {
        edit(["plugins", match?.index ?? file.config.plugins.length], plugin);
    } else {
        edit(["plugins"], [plugin]);
    }

    if (updated !== file.text) {
        const targetDir = path.dirname(file.target);
        fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
        const stagingDir = fs.mkdtempSync(path.join(targetDir, ".llama-swap-"));
        const staged = path.join(stagingDir, "config");
        try {
            fs.writeFileSync(staged, updated, { mode: file.mode });
            fs.chmodSync(staged, file.mode);
            const current = fs.existsSync(file.target) ? fs.readFileSync(file.target, "utf8") : undefined;
            if (current !== (files.includes(file) ? file.text : undefined)) {
                throw new Error(`${file.filename} changed during installation. Rerun the installer.`);
            }
            fs.renameSync(staged, file.target);
        } finally {
            fs.rmSync(staged, { force: true });
            fs.rmdirSync(stagingDir);
        }
    }
    console.log(`llama-swap configured in ${file.filename}`);
} catch (error) {
    console.error(`Installation failed: ${error instanceof TypeError && error.code === "ERR_INVALID_URL" ?
        "Provide a valid llama-swap /v1 URL." : error.message}`);
    process.exitCode = 1;
}
NODE

if [[ -t 0 && -t 1 ]]; then
    read -r -p "Sign in now for a protected endpoint? [y/N] " answer || answer=
    if [[ "$answer" == [yY] || "$answer" == [yY][eE][sS] ]]; then
        if ! opencode auth login llama-swap --method key; then
            echo "Plugin configured. To retry sign-in, use /connect → llama-swap → API key." >&2
            exit 1
        fi
    fi
fi

echo "In OpenCode, use /connect → llama-swap → API key if sign-in is needed, then /models."
