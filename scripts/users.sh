#!/bin/sh
# Thin wrapper so user management feels like bash:
#   ./scripts/users.sh list
#   ./scripts/users.sh create alice          # prompts for password securely
#   ./scripts/users.sh set-password alice    # resets password, revokes sessions
#
# The wrapper uses docker-compose.yml by default. Override it with
# -f/--compose-file <file> or COMPOSE_FILE when using another Compose file.
#   ./scripts/users.sh -f docker-compose.yml list
#   COMPOSE_FILE=docker-compose.yml ./scripts/users.sh list
#
# Commands missing a required username prompt for it when interactive.
#
# Runs manage_users.py inside the API container when it's up,
# otherwise falls back to the local venv (hub/api/.venv).
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"

usage() {
    echo "Usage: $(basename "$0") [-f|--compose-file <file>] <command> [args]" >&2
    echo "" >&2
    echo "Commands:" >&2
    echo "  list                                   List users" >&2
    echo "  create <username> [--password PW|--no-password]   (private mode only)" >&2
    echo "  set-password <username> [--password PW] [--force] (private mode only)" >&2
    echo "  clear-password <username>                         (private mode only)" >&2
    echo "  enable|disable <username>" >&2
    echo "" >&2
    echo "Compose file: -f <file> or COMPOSE_FILE (default: docker-compose.yml)" >&2
    echo "" >&2
    echo "Examples:" >&2
    echo "  ./scripts/users.sh list" >&2
    echo "  ./scripts/users.sh create alice" >&2
    echo "  ./scripts/users.sh -f docker-compose.yml list" >&2
}

# Extract our own -f/--compose-file flag while preserving exact argument
# boundaries (passwords or usernames may contain spaces or glob characters).
SHOW_HELP=0
EXPLICIT_COMPOSE=0
ARGC=$#
i=0
while [ "$i" -lt "$ARGC" ]; do
    arg="$1"
    shift
    i=$((i + 1))
    case "$arg" in
        -f|--compose-file)
            if [ "$i" -ge "$ARGC" ]; then
                echo "Missing value for $arg" >&2
                exit 1
            fi
            COMPOSE_FILE="$1"
            EXPLICIT_COMPOSE=1
            shift
            i=$((i + 1))
            ;;
        --compose-file=*)
            COMPOSE_FILE="${arg#--compose-file=}"
            EXPLICIT_COMPOSE=1
            ;;
        -h|--help)
            SHOW_HELP=1
            set -- "$@" "$arg"
            ;;
        *)
            set -- "$@" "$arg"
            ;;
    esac
done

case "$COMPOSE_FILE" in
    /*) COMPOSE_PATH="$COMPOSE_FILE" ;;
    *)  COMPOSE_PATH="$ROOT/$COMPOSE_FILE" ;;
esac

# No command at all: friendly usage, no docker calls.
if [ $# -eq 0 ]; then
    usage
    exit 2
fi

stack_up() {
    # True when the API container of the selected Compose file is running.
    [ -f "$COMPOSE_PATH" ] && command -v docker >/dev/null 2>&1 && \
        docker compose -f "$COMPOSE_PATH" ps --status running --services 2>/dev/null | grep -qx "api"
}

if [ "$SHOW_HELP" -eq 1 ]; then
    # Help needs no stack: prefer the local venv, else the running
    # container, else just our own usage.
    usage
    VENV_HELP="$ROOT/hub/api/.venv"
    if [ -x "$VENV_HELP/bin/python" ]; then
        cd "$ROOT/hub/api"
        exec "$VENV_HELP/bin/python" manage_users.py "$@"
    fi
    if [ -f "$COMPOSE_PATH" ] && stack_up; then
        exec docker compose -f "$COMPOSE_PATH" exec -T api python /hub/manage_users.py "$@"
    fi
    exit 0
fi

# Fill in a missing username interactively instead of dumping an
# argparse error. Skip option values (e.g. `--password SECRET`) when checking
# whether a positional username was supplied.
CMD="$1"
case "$CMD" in
    create|set-password|clear-password|enable|disable)
        HAS_USER=0
        SKIP_NEXT=0
        FIRST=1
        for a in "$@"; do
            if [ "$FIRST" -eq 1 ]; then
                FIRST=0
                continue
            fi
            if [ "$SKIP_NEXT" -eq 1 ]; then
                SKIP_NEXT=0
                continue
            fi
            case "$a" in
                --password) SKIP_NEXT=1 ;;
                --password=*|-*) ;;
                *) HAS_USER=1; break ;;
            esac
        done
        if [ "$HAS_USER" -eq 0 ] && [ -t 0 ]; then
            printf "Username: " >&2
            read -r INPUT_USER
            if [ -z "$INPUT_USER" ]; then
                echo "username is required" >&2
                exit 2
            fi
            set -- "$@" "$INPUT_USER"
        fi
        ;;
esac

if [ "$EXPLICIT_COMPOSE" -eq 1 ] && [ ! -f "$COMPOSE_PATH" ]; then
    echo "Compose file not found: $COMPOSE_PATH" >&2
    exit 1
fi

if stack_up; then
    if [ -t 0 ]; then
        # Interactive terminal: let compose allocate a TTY so the secure
        # getpass() password prompt inside the container works.
        exec docker compose -f "$COMPOSE_PATH" exec api python /hub/manage_users.py "$@"
    fi
    # Non-interactive (pipe/CI): no TTY to allocate; password must come
    # via --password (or --no-password in private mode).
    exec docker compose -f "$COMPOSE_PATH" exec -T api python /hub/manage_users.py "$@"
fi

VENV="$ROOT/hub/api/.venv"
if [ -x "$VENV/bin/python" ]; then
    cd "$ROOT/hub/api"
    exec "$VENV/bin/python" manage_users.py "$@"
fi

echo "API container is not running and no local venv found." >&2
echo "Start the stack first: docker compose up -d" >&2
exit 1
