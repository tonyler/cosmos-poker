# env.sh — load_env <file>: export every setting in an env file, read the way
# the app reads it (Node's parseEnv, as in ecosystem.config.cjs). A value with
# spaces, such as a wallet's 24 words, needs no quotes. Never prints values.
load_env() {
  local pair
  [ -f "$1" ] || { echo "load_env: $1 not found" >&2; return 1; }
  while IFS= read -r -d '' pair; do
    export "$pair"
  done < <(node -e '
    const { parseEnv } = require("node:util")
    const env = parseEnv(require("fs").readFileSync(process.argv[1], "utf8"))
    for (const [k, v] of Object.entries(env)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) process.stdout.write(`${k}=${v}\0`)
    }' "$1")
}
