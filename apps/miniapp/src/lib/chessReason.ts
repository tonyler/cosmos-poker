/** How a chess game ended, in as few words as a chip can hold. */
export const REASON_LABEL: Record<string, string> = {
  checkmate: 'Checkmate',
  stalemate: 'Stalemate',
  resignation: 'Resignation',
  timeout: 'On time',
  timeout_insufficient_material: 'Time, no mate possible',
  draw_agreement: 'Agreed',
  insufficient_material: 'No mate possible',
  fifty_move: '50-move rule',
  threefold_repetition: 'Repetition',
}
