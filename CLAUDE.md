# Top priority

I want this to be as perfect as Linear's website or Apple Notes: simple purpose, simple architecture, simple design, simple implementation. Cut taglines, helper text and secondary labels. If a screen needs them to make sense, fix the layout. Every decision should elevate the user experience (UX), developer experience (DX) and agent experience (AX) at once, without breaking anything.

# Working in this repo

To run and check the app yourself, use the sandbox harness: `sandbox/sb up`,
then `sandbox/sb smoke`. It runs the full stack natively (no Docker, no
Telegram) and lets you open the real miniapp as fake users. See
`sandbox/README.md`.

After changing code:
- miniapp (`apps/miniapp`): `sandbox/sb build-ui`, then check with `sandbox/sb shot <user> --text`
- API, gateway or bots: `sandbox/sb restart`, then `sandbox/sb logs <svc>`
- before finishing: `sandbox/sb smoke` and `sandbox/sb test --all` (every suite CI runs, no Docker needed)

Show the user screenshots of UI changes (they land in `sandbox/.data/shots/`).
