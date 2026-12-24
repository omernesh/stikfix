/** What a screen reader says for a note's pin and for its row in the list. */
export function noteName(note: { serial: string; status: string; text: string; reply?: string }): string {
  const cut = (text: string) => {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > 120 ? `${line.slice(0, 119)}…` : line;
  };
  const text = cut(note.text) || 'empty';
  const reply = note.reply && cut(note.reply) ? `. Answer: ${cut(note.reply)}` : '';
  return `Note ${note.serial}, ${note.status}: ${text}${reply}`;
}
