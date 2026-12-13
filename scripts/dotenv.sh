# Read a single setting from a local .env as data, without executing it.
dotenv_value() {
    local file=$1 name=$2 line value=
    local assignment="^[[:space:]]*$name[[:space:]]*=(.*)$"
    [[ -f $file ]] || return 0

    while IFS= read -r line || [[ -n $line ]]; do
        [[ $line =~ $assignment ]] || continue
        value=${BASH_REMATCH[1]}
        value=${value#"${value%%[![:space:]]*}"}
        value=${value%"${value##*[![:space:]]}"}
        case $value in
            \"*\"|\'*\') value=${value:1:-1} ;;
        esac
    done < "$file"

    printf '%s' "$value"
}
