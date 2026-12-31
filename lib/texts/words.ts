/** Why a text didn't arrive, in the owner's words. */
export function textProblem(code: string | null | undefined): string {
  switch (code) {
    case '21610': case 'OPTED_OUT': return 'The client replied STOP to texts'
    case '21211': case '21614': case 'BAD_NUMBER': return 'The phone number isn’t valid'
    case 'ABROAD': return 'The number is from another country'
    case '30003': case '30005': case '63003': return 'The phone was off or can’t be reached'
    case '30006': return 'This number can’t receive texts'
    case 'Interrupted': case 'NO_ANSWER': return 'Not confirmed as sent'
    default: return 'Not delivered'
  }
}
