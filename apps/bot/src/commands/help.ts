import type { Context } from 'grammy'

export async function handleHelp(ctx: Context): Promise<void> {
  await ctx.reply(
    `<b>How it works</b>\n\n` +
    `1. Deposit ATOM to your account (/deposit)\n` +
    `2. Join a sit-and-go tournament (/sngs)\n` +
    `3. Play poker in the mini app\n` +
    `4. Winners receive ATOM payouts automatically\n\n` +
    `<b>Provably fair</b>\n` +
    `Every hand uses a commit-reveal shuffle. After each game, you can verify the shuffle was fair by checking the seed reveal in the hand history.\n\n` +
    `<b>Commands</b>\n` +
    `/balance — your current balance\n` +
    `/deposit — deposit address and memo\n` +
    `/sngs — open tournaments\n` +
    `/notifications — toggle turn notifications\n` +
    `/limits — your spending limits and exclusion status\n` +
    `/selfexclude — self-exclude for a period\n` +
    `/help — this message`,
    { parse_mode: 'HTML' },
  )
}
